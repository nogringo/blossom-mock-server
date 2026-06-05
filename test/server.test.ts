import { Buffer } from "node:buffer";
import { describe, expect, it } from "vitest";
import { createMockBlossomServer } from "../src/index.js";
import { readDescriptor, sha256, startServer, upload } from "./helpers.js";

describe("mock blossom server", () => {
  it("uploads binary data and returns a blob descriptor", async () => {
    const server = await startServer();
    const data = Buffer.from("hello blossom");

    const response = await upload(server.url as string, data, { "Content-Type": "text/plain" });
    const descriptor = await readDescriptor(response);

    expect(response.status).toBe(201);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(descriptor).toEqual({
      url: `${server.url}/${sha256(data)}.txt`,
      sha256: sha256(data),
      size: data.byteLength,
      type: "text/plain",
      uploaded: expect.any(Number)
    });
    expect(server.hasBlob(descriptor.sha256)).toBe(true);
    expect(server.getBlob(descriptor.sha256)?.data).toEqual(new Uint8Array(data));
  });

  it("returns 200 and the existing descriptor for duplicate uploads", async () => {
    const server = await startServer();
    const data = Buffer.from("same blob");

    const first = await upload(server.url as string, data, { "Content-Type": "text/plain" });
    const firstDescriptor = await readDescriptor(first);
    const second = await upload(server.url as string, data, { "Content-Type": "image/png" });
    const secondDescriptor = await readDescriptor(second);

    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(secondDescriptor).toEqual(firstDescriptor);
    expect(server.getBlobs()).toHaveLength(1);
  });

  it("retrieves blobs with GET and HEAD using hash paths with optional extensions", async () => {
    const server = await startServer();
    const data = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const uploadResponse = await upload(server.url as string, data, { "Content-Type": "image/png" });
    const descriptor = await readDescriptor(uploadResponse);

    const getResponse = await fetch(`${server.url}/${descriptor.sha256}`);
    const getWithExtensionResponse = await fetch(descriptor.url);
    const headResponse = await fetch(`${server.url}/${descriptor.sha256}.anything`, { method: "HEAD" });

    expect(getResponse.status).toBe(200);
    expect(getResponse.headers.get("content-type")).toBe("image/png");
    expect(getResponse.headers.get("content-length")).toBe(String(data.byteLength));
    expect(new Uint8Array(await getResponse.arrayBuffer())).toEqual(new Uint8Array(data));

    expect(getWithExtensionResponse.status).toBe(200);
    expect(new Uint8Array(await getWithExtensionResponse.arrayBuffer())).toEqual(new Uint8Array(data));

    expect(headResponse.status).toBe(200);
    expect(headResponse.headers.get("content-type")).toBe("image/png");
    expect(headResponse.headers.get("content-length")).toBe(String(data.byteLength));
    expect(await headResponse.text()).toBe("");
  });

  it("supports byte range requests", async () => {
    const server = await startServer();
    const data = Buffer.from("0123456789");
    const uploadResponse = await upload(server.url as string, data);
    const descriptor = await readDescriptor(uploadResponse);

    const response = await fetch(`${server.url}/${descriptor.sha256}`, { headers: { Range: "bytes=2-5" } });

    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe("bytes 2-5/10");
    expect(response.headers.get("content-length")).toBe("4");
    expect(await response.text()).toBe("2345");
  });

  it("supports suffix byte range requests", async () => {
    const server = await startServer();
    const data = Buffer.from("0123456789");
    const uploadResponse = await upload(server.url as string, data);
    const descriptor = await readDescriptor(uploadResponse);

    const response = await fetch(`${server.url}/${descriptor.sha256}`, { headers: { Range: "bytes=-3" } });

    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe("bytes 7-9/10");
    expect(await response.text()).toBe("789");
  });

  it("rejects invalid ranges", async () => {
    const server = await startServer();
    const data = Buffer.from("tiny");
    const uploadResponse = await upload(server.url as string, data);
    const descriptor = await readDescriptor(uploadResponse);

    const response = await fetch(`${server.url}/${descriptor.sha256}`, { headers: { Range: "bytes=20-30" } });

    expect(response.status).toBe(416);
    expect(response.headers.get("content-range")).toBe("bytes */4");
    expect(response.headers.get("x-reason")).toBe("Range not satisfiable");
  });

  it("accepts matching X-SHA-256 and rejects mismatches", async () => {
    const server = await startServer();
    const data = Buffer.from("hash checked");

    const accepted = await upload(server.url as string, data, { "X-SHA-256": sha256(data) });
    const rejected = await upload(server.url as string, "different", { "X-SHA-256": sha256("not different") });

    expect(accepted.status).toBe(201);
    expect(rejected.status).toBe(409);
    expect(rejected.headers.get("x-reason")).toBe("X-SHA-256 does not match request body");
    expect(server.hasBlob(sha256("different"))).toBe(false);
  });

  it("returns CORS headers for errors and OPTIONS", async () => {
    const server = await startServer();

    const missing = await fetch(`${server.url}/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`);
    const options = await fetch(`${server.url}/whatever`, { method: "OPTIONS" });

    expect(missing.status).toBe(404);
    expect(missing.headers.get("access-control-allow-origin")).toBe("*");
    expect(missing.headers.get("x-reason")).toBe("Blob not found");

    expect(options.status).toBe(204);
    expect(options.headers.get("access-control-allow-origin")).toBe("*");
    expect(options.headers.get("access-control-allow-headers")).toBe("Authorization, *");
    expect(options.headers.get("access-control-allow-methods")).toBe("GET, HEAD, PUT, DELETE");
  });

  it("seeds, resets, and keeps instances isolated", async () => {
    const first = createMockBlossomServer();
    const second = createMockBlossomServer();

    await first.start();
    await second.start();

    try {
      const [seeded] = first.seed([{ data: "seeded", type: "text/plain", uploaded: 123 }]);

      expect(seeded).toEqual({
        sha256: sha256("seeded"),
        size: 6,
        type: "text/plain",
        uploaded: 123,
        data: new Uint8Array(Buffer.from("seeded"))
      });
      expect(first.getBlobs()).toHaveLength(1);
      expect(second.getBlobs()).toHaveLength(0);

      const retrieved = await fetch(`${first.url}/${seeded?.sha256}`);
      expect(await retrieved.text()).toBe("seeded");

      first.reset();
      expect(first.getBlobs()).toHaveLength(0);
    } finally {
      await first.stop();
      await second.stop();
    }
  });

  it("returns coherent errors for endpoints outside the v1 scope", async () => {
    const server = await startServer();

    const deleteResponse = await fetch(`${server.url}/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`, { method: "DELETE" });
    const listResponse = await fetch(`${server.url}/list/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`);

    expect(deleteResponse.status).toBe(405);
    expect(deleteResponse.headers.get("x-reason")).toBe("Method not allowed");

    expect(listResponse.status).toBe(400);
    expect(listResponse.headers.get("x-reason")).toBe("Path must be /<sha256> with an optional file extension");
  });
});
