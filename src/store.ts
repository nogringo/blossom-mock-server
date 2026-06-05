import { createHash } from "node:crypto";
import { Buffer } from "node:buffer";
import type { BlobData, BlobSeed, StoredBlob } from "./types.js";

const DEFAULT_MIME_TYPE = "application/octet-stream";

export type InsertResult = {
  status: "stored" | "duplicate";
  blob: StoredBlob;
};

export class InMemoryBlobStore {
  readonly #blobs = new Map<string, StoredBlob>();

  insert(seed: BlobSeed, now = unixNow()): InsertResult {
    const data = toBytes(seed.data);
    const sha256 = hashBytes(data);
    const current = this.#blobs.get(sha256);

    if (current !== undefined) {
      return { status: "duplicate", blob: cloneStoredBlob(current) };
    }

    const blob: StoredBlob = {
      sha256,
      size: data.byteLength,
      type: seed.type ?? DEFAULT_MIME_TYPE,
      uploaded: seed.uploaded ?? now,
      data
    };

    this.#blobs.set(sha256, cloneStoredBlob(blob));
    return { status: "stored", blob: cloneStoredBlob(blob) };
  }

  get(sha256: string): StoredBlob | undefined {
    const blob = this.#blobs.get(sha256);
    return blob === undefined ? undefined : cloneStoredBlob(blob);
  }

  has(sha256: string): boolean {
    return this.#blobs.has(sha256);
  }

  getAll(): StoredBlob[] {
    return [...this.#blobs.values()].map(cloneStoredBlob);
  }

  clear(): void {
    this.#blobs.clear();
  }
}

export function hashBytes(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

export function cloneStoredBlob(blob: StoredBlob): StoredBlob {
  return {
    sha256: blob.sha256,
    size: blob.size,
    type: blob.type,
    uploaded: blob.uploaded,
    data: new Uint8Array(blob.data)
  };
}

function toBytes(data: BlobData): Uint8Array {
  if (typeof data === "string") return Buffer.from(data);
  if (data instanceof ArrayBuffer) return new Uint8Array(data.slice(0));

  return new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
}

function unixNow(): number {
  return Math.floor(Date.now() / 1000);
}
