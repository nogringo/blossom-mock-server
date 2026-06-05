import type { Server } from "node:http";

export type BlobData = ArrayBuffer | ArrayBufferView | string;

export type BlobSeed = {
  data: BlobData;
  type?: string;
  uploaded?: number;
};

export type BlobDescriptor = {
  url: string;
  sha256: string;
  size: number;
  type: string;
  uploaded: number;
};

export type StoredBlob = {
  sha256: string;
  size: number;
  type: string;
  uploaded: number;
  data: Uint8Array;
};

export type MockBlossomOptions = {
  host?: string;
  port?: number;
};

export type MockBlossom = {
  readonly url: string | undefined;
  start(): Promise<void>;
  stop(): Promise<void>;
  reset(): void;
  seed(blobs: BlobSeed[]): StoredBlob[];
  getBlobs(): StoredBlob[];
  getBlob(sha256: string): StoredBlob | undefined;
  hasBlob(sha256: string): boolean;
};

export type InternalBlossomOptions = Required<MockBlossomOptions>;

export type ServerAddress = ReturnType<Server["address"]>;
