import { beforeEach, describe, expect, it, vi } from "vitest";
import { VercelBlobObjectStore } from "../client";

vi.mock("@vercel/blob", () => ({
  put: vi.fn(),
  get: vi.fn(),
  del: vi.fn(),
}));

const { put, get, del } = await import("@vercel/blob");
const putMock = vi.mocked(put);
const getMock = vi.mocked(get);
const delMock = vi.mocked(del);

const TOKEN = "vercel_blob_rw_test";

describe("VercelBlobObjectStore", () => {
  beforeEach(() => {
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", "");
    putMock.mockReset();
    getMock.mockReset();
    delMock.mockReset();
  });

  describe("constructor", () => {
    it("throws when no token is available", () => {
      expect(() => new VercelBlobObjectStore()).toThrow(/BLOB_READ_WRITE_TOKEN/);
    });

    it("accepts an explicit token argument", () => {
      expect(() => new VercelBlobObjectStore(TOKEN)).not.toThrow();
    });

    it("reads the token from the environment", () => {
      vi.stubEnv("BLOB_READ_WRITE_TOKEN", TOKEN);
      expect(() => new VercelBlobObjectStore()).not.toThrow();
    });
  });

  describe("put", () => {
    it("writes a private, overwritable object at the exact key", async () => {
      const store = new VercelBlobObjectStore(TOKEN);
      putMock.mockResolvedValueOnce({} as never);

      await store.put("a/b.json", "[1]", "application/json");

      expect(putMock).toHaveBeenCalledWith("a/b.json", "[1]", {
        access: "private",
        contentType: "application/json",
        allowOverwrite: true,
        addRandomSuffix: false,
        token: TOKEN,
      });
    });
  });

  describe("get", () => {
    it("returns the body from the get() stream", async () => {
      const store = new VercelBlobObjectStore(TOKEN);
      getMock.mockResolvedValueOnce({
        statusCode: 200,
        stream: new Response("[1]").body,
        headers: new Headers(),
        blob: {},
      } as never);

      expect(await store.get("a/b.json")).toBe("[1]");
      expect(getMock).toHaveBeenCalledWith("a/b.json", {
        access: "private",
        token: TOKEN,
      });
    });

    it("returns null when get returns null", async () => {
      const store = new VercelBlobObjectStore(TOKEN);
      getMock.mockResolvedValueOnce(null as never);

      expect(await store.get("a/b.json")).toBeNull();
    });

    it("returns null on a non-200 result", async () => {
      const store = new VercelBlobObjectStore(TOKEN);
      getMock.mockResolvedValueOnce({ statusCode: 304, stream: null } as never);

      expect(await store.get("a/b.json")).toBeNull();
    });
  });

  describe("deleteMany", () => {
    it("deletes every key in a single del() call", async () => {
      const store = new VercelBlobObjectStore(TOKEN);
      delMock.mockResolvedValue(undefined as never);

      await store.deleteMany(["a/0.json", "a/1.json"]);

      expect(delMock).toHaveBeenCalledTimes(1);
      expect(delMock).toHaveBeenCalledWith(["a/0.json", "a/1.json"], { token: TOKEN });
    });

    it("skips del() when there are no keys", async () => {
      const store = new VercelBlobObjectStore(TOKEN);

      await store.deleteMany([]);

      expect(delMock).not.toHaveBeenCalled();
    });
  });
});
