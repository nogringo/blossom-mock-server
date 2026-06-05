import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { Buffer } from "node:buffer";
import { hashBytes, InMemoryBlobStore } from "./store.js";
import type { BlobDescriptor, BlobSeed, InternalBlossomOptions, MockBlossom, MockBlossomOptions, ServerAddress, StoredBlob } from "./types.js";

const HEX_64 = /^[0-9a-f]{64}$/;
const SHA256_PATH = /^\/([0-9a-f]{64})(?:\.([A-Za-z0-9][A-Za-z0-9_-]*))?$/;
const DEFAULT_MIME_TYPE = "application/octet-stream";

type ErrorStatus = 400 | 404 | 405 | 409 | 416 | 500;

type ParsedRange =
  | { ok: true; start: number; end: number }
  | { ok: false };

export class MockBlossomServer implements MockBlossom {
  readonly #options: InternalBlossomOptions;
  readonly #store = new InMemoryBlobStore();
  #httpServer: Server | undefined;
  #url: string | undefined;

  constructor(options: MockBlossomOptions = {}) {
    this.#options = {
      host: options.host ?? "127.0.0.1",
      port: options.port ?? 0
    };
  }

  get url(): string | undefined {
    return this.#url;
  }

  async start(): Promise<void> {
    if (this.#httpServer !== undefined) return;

    const httpServer = createServer((request, response) => {
      void this.#handleRequest(request, response).catch((error: unknown) => {
        sendError(response, 500, error instanceof Error ? error.message : "Internal server error");
      });
    });

    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => {
        httpServer.off("listening", onListening);
        reject(error);
      };
      const onListening = () => {
        httpServer.off("error", onError);
        resolve();
      };

      httpServer.once("error", onError);
      httpServer.once("listening", onListening);
      httpServer.listen(this.#options.port, this.#options.host);
    });

    this.#httpServer = httpServer;
    this.#url = buildServerUrl(this.#options.host, httpServer.address());
  }

  async stop(): Promise<void> {
    const httpServer = this.#httpServer;
    if (httpServer === undefined) return;

    await new Promise<void>((resolve, reject) => {
      httpServer.close((error) => {
        if (error !== undefined) reject(error);
        else resolve();
      });
    });

    this.#httpServer = undefined;
    this.#url = undefined;
  }

  reset(): void {
    this.#store.clear();
  }

  seed(blobs: BlobSeed[]): StoredBlob[] {
    return blobs.map((blob) => this.#store.insert(blob).blob);
  }

  getBlobs(): StoredBlob[] {
    return this.#store.getAll();
  }

  getBlob(sha256: string): StoredBlob | undefined {
    return this.#store.get(sha256);
  }

  hasBlob(sha256: string): boolean {
    return this.#store.has(sha256);
  }

  async #handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    setCorsHeaders(response);

    if (request.method === "OPTIONS") {
      response.statusCode = 204;
      response.end();
      return;
    }

    const url = new URL(request.url ?? "/", "http://127.0.0.1");

    if (request.method === "PUT" && url.pathname === "/upload") {
      await this.#handleUpload(request, response);
      return;
    }

    if (request.method === "GET" || request.method === "HEAD") {
      this.#handleBlobRead(request, response, url.pathname);
      return;
    }

    sendError(response, 405, "Method not allowed");
  }

  async #handleUpload(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const expectedSha256 = request.headers["x-sha-256"];

    if (Array.isArray(expectedSha256) || (expectedSha256 !== undefined && !HEX_64.test(expectedSha256))) {
      sendError(response, 400, "X-SHA-256 must be a 64 character lowercase hex string");
      return;
    }

    const data = await readRequestBody(request);
    const actualSha256 = hashBytes(data);
    if (expectedSha256 !== undefined && expectedSha256 !== actualSha256) {
      sendError(response, 409, "X-SHA-256 does not match request body");
      return;
    }

    const result = this.#store.insert({
      data,
      type: normalizeMimeType(request.headers["content-type"])
    });

    const descriptor = this.#buildDescriptor(result.blob);
    sendJson(response, result.status === "stored" ? 201 : 200, descriptor);
  }

  #handleBlobRead(request: IncomingMessage, response: ServerResponse, pathname: string): void {
    const parsedPath = parseBlobPath(pathname);

    if (parsedPath === undefined) {
      sendError(response, 400, "Path must be /<sha256> with an optional file extension");
      return;
    }

    const blob = this.#store.get(parsedPath.sha256);
    if (blob === undefined) {
      sendError(response, 404, "Blob not found");
      return;
    }

    const rangeHeader = request.headers.range;
    if (Array.isArray(rangeHeader)) {
      sendError(response, 400, "Range header must not be repeated");
      return;
    }

    const data = Buffer.from(blob.data);
    response.setHeader("Content-Type", blob.type);
    response.setHeader("Accept-Ranges", "bytes");

    if (rangeHeader === undefined) {
      response.statusCode = 200;
      response.setHeader("Content-Length", blob.size);
      if (request.method === "HEAD") response.end();
      else response.end(data);
      return;
    }

    const range = parseRange(rangeHeader, blob.size);
    if (!range.ok) {
      response.setHeader("Content-Range", `bytes */${blob.size}`);
      sendError(response, 416, "Range not satisfiable");
      return;
    }

    const body = data.subarray(range.start, range.end + 1);
    response.statusCode = 206;
    response.setHeader("Content-Length", body.byteLength);
    response.setHeader("Content-Range", `bytes ${range.start}-${range.end}/${blob.size}`);
    if (request.method === "HEAD") response.end();
    else response.end(body);
  }

  #buildDescriptor(blob: StoredBlob): BlobDescriptor {
    const baseUrl = this.#url;
    if (baseUrl === undefined) throw new Error("Cannot build blob descriptor before server start");

    return {
      url: `${baseUrl}/${blob.sha256}.${extensionForMimeType(blob.type)}`,
      sha256: blob.sha256,
      size: blob.size,
      type: blob.type,
      uploaded: blob.uploaded
    };
  }
}

export function createMockBlossomServer(options?: MockBlossomOptions): MockBlossom {
  return new MockBlossomServer(options);
}

function parseBlobPath(pathname: string): { sha256: string } | undefined {
  const match = SHA256_PATH.exec(pathname);
  if (match === null || match[1] === undefined) return undefined;
  return { sha256: match[1] };
}

function parseRange(header: string, size: number): ParsedRange {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (match === null) return { ok: false };

  const [, startText, endText] = match;
  if (startText === "" && endText === "") return { ok: false };

  if (startText === "") {
    const suffixLength = Number(endText);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0 || size === 0) return { ok: false };

    return {
      ok: true,
      start: Math.max(0, size - suffixLength),
      end: size - 1
    };
  }

  const start = Number(startText);
  const end = endText === "" ? size - 1 : Number(endText);

  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return { ok: false };
  if (start < 0 || end < start || start >= size) return { ok: false };

  return { ok: true, start, end: Math.min(end, size - 1) };
}

function normalizeMimeType(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return normalizeMimeType(value[0]);
  if (value === undefined) return DEFAULT_MIME_TYPE;

  const [mimeType] = value.split(";", 1);
  const normalized = mimeType?.trim().toLowerCase();
  return normalized === undefined || normalized.length === 0 ? DEFAULT_MIME_TYPE : normalized;
}

function extensionForMimeType(type: string): string {
  switch (type) {
    case "application/json":
      return "json";
    case "application/pdf":
      return "pdf";
    case "image/gif":
      return "gif";
    case "image/jpeg":
      return "jpg";
    case "image/png":
      return "png";
    case "image/webp":
      return "webp";
    case "text/plain":
      return "txt";
    case "video/mp4":
      return "mp4";
    default:
      return "bin";
  }
}

async function readRequestBody(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];

  for await (const chunk of request) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }

  return Buffer.concat(chunks);
}

function sendJson(response: ServerResponse, statusCode: number, value: unknown): void {
  const body = Buffer.from(JSON.stringify(value));
  response.statusCode = statusCode;
  response.setHeader("Content-Type", "application/json");
  response.setHeader("Content-Length", body.byteLength);
  response.end(body);
}

function sendError(response: ServerResponse, statusCode: ErrorStatus, reason: string): void {
  if (!response.headersSent) {
    response.statusCode = statusCode;
    response.setHeader("X-Reason", reason);
    response.setHeader("Content-Type", "text/plain");
    response.setHeader("Content-Length", Buffer.byteLength(reason));
  }

  response.end(reason);
}

function setCorsHeaders(response: ServerResponse): void {
  response.setHeader("Access-Control-Allow-Origin", "*");
  response.setHeader("Access-Control-Allow-Headers", "Authorization, *");
  response.setHeader("Access-Control-Allow-Methods", "GET, HEAD, PUT, DELETE");
  response.setHeader("Access-Control-Max-Age", "86400");
}

function buildServerUrl(host: string, address: ServerAddress): string {
  if (address === null || typeof address === "string") throw new Error("Could not determine Blossom server address");
  const normalizedHost = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  return `http://${normalizedHost}:${address.port}`;
}
