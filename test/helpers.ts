import { createHash } from "node:crypto";
import { Buffer } from "node:buffer";
import { afterEach, expect } from "vitest";
import { createMockBlossomServer, type BlobDescriptor, type MockBlossom } from "../src/index.js";

const runningServers: MockBlossom[] = [];

afterEach(async () => {
  await Promise.all(runningServers.splice(0).map((server) => server.stop()));
});

export async function startServer(): Promise<MockBlossom> {
  const server = createMockBlossomServer();
  await server.start();
  expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  runningServers.push(server);
  return server;
}

export async function upload(url: string, data: Uint8Array | string, headers: HeadersInit = {}): Promise<Response> {
  return fetch(`${url}/upload`, {
    method: "PUT",
    headers,
    body: data
  });
}

export async function readDescriptor(response: Response): Promise<BlobDescriptor> {
  return (await response.json()) as BlobDescriptor;
}

export function sha256(data: Uint8Array | string): string {
  return createHash("sha256").update(typeof data === "string" ? Buffer.from(data) : data).digest("hex");
}
