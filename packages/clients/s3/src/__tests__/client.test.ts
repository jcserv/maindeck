import { beforeEach, describe, expect, it, vi } from "vitest";
import { S3ObjectStore } from "../client";

const sendMock = vi.fn();

vi.mock("@aws-sdk/client-s3", () => ({
  S3Client: vi.fn(function () {
    return { send: sendMock };
  }),
  PutObjectCommand: vi.fn(function (input: unknown) {
    return { __cmd: "Put", input };
  }),
  GetObjectCommand: vi.fn(function (input: unknown) {
    return { __cmd: "Get", input };
  }),
  DeleteObjectsCommand: vi.fn(function (input: unknown) {
    return { __cmd: "DeleteObjects", input };
  }),
}));

const {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectsCommand,
} = await import("@aws-sdk/client-s3");
const S3ClientMock = vi.mocked(S3Client);
const PutObjectCommandMock = vi.mocked(PutObjectCommand);
const GetObjectCommandMock = vi.mocked(GetObjectCommand);
const DeleteObjectsCommandMock = vi.mocked(DeleteObjectsCommand);

const CONFIG = {
  region: "auto",
  endpoint: "https://acct.r2.cloudflarestorage.com",
  accessKeyId: "AKIA-test",
  secretAccessKey: "secret-test",
  bucket: "maindeck-test",
} as const;

describe("S3ObjectStore", () => {
  beforeEach(() => {
    vi.stubEnv("S3_REGION", "");
    vi.stubEnv("S3_ENDPOINT", "");
    vi.stubEnv("S3_ACCESS_KEY_ID", "");
    vi.stubEnv("S3_SECRET_ACCESS_KEY", "");
    vi.stubEnv("S3_BUCKET", "");
    sendMock.mockReset();
    S3ClientMock.mockClear();
    PutObjectCommandMock.mockClear();
    GetObjectCommandMock.mockClear();
    DeleteObjectsCommandMock.mockClear();
  });

  describe("constructor", () => {
    it("throws when S3_REGION is missing", () => {
      vi.stubEnv("S3_ACCESS_KEY_ID", CONFIG.accessKeyId);
      vi.stubEnv("S3_SECRET_ACCESS_KEY", CONFIG.secretAccessKey);
      vi.stubEnv("S3_BUCKET", CONFIG.bucket);
      expect(() => new S3ObjectStore()).toThrow(/S3_REGION/);
    });

    it("throws when S3_ACCESS_KEY_ID is missing", () => {
      vi.stubEnv("S3_REGION", CONFIG.region);
      vi.stubEnv("S3_SECRET_ACCESS_KEY", CONFIG.secretAccessKey);
      vi.stubEnv("S3_BUCKET", CONFIG.bucket);
      expect(() => new S3ObjectStore()).toThrow(/S3_ACCESS_KEY_ID/);
    });

    it("throws when S3_SECRET_ACCESS_KEY is missing", () => {
      vi.stubEnv("S3_REGION", CONFIG.region);
      vi.stubEnv("S3_ACCESS_KEY_ID", CONFIG.accessKeyId);
      vi.stubEnv("S3_BUCKET", CONFIG.bucket);
      expect(() => new S3ObjectStore()).toThrow(/S3_SECRET_ACCESS_KEY/);
    });

    it("throws when S3_BUCKET is missing", () => {
      vi.stubEnv("S3_REGION", CONFIG.region);
      vi.stubEnv("S3_ACCESS_KEY_ID", CONFIG.accessKeyId);
      vi.stubEnv("S3_SECRET_ACCESS_KEY", CONFIG.secretAccessKey);
      expect(() => new S3ObjectStore()).toThrow(/S3_BUCKET/);
    });

    it("accepts an explicit config object", () => {
      expect(() => new S3ObjectStore(CONFIG)).not.toThrow();
      expect(S3ClientMock).toHaveBeenCalledTimes(1);
      expect(S3ClientMock).toHaveBeenCalledWith({
        region: CONFIG.region,
        endpoint: CONFIG.endpoint,
        forcePathStyle: true,
        credentials: {
          accessKeyId: CONFIG.accessKeyId,
          secretAccessKey: CONFIG.secretAccessKey,
        },
      });
    });

    it("reads config from the environment", () => {
      vi.stubEnv("S3_REGION", CONFIG.region);
      vi.stubEnv("S3_ENDPOINT", CONFIG.endpoint);
      vi.stubEnv("S3_ACCESS_KEY_ID", CONFIG.accessKeyId);
      vi.stubEnv("S3_SECRET_ACCESS_KEY", CONFIG.secretAccessKey);
      vi.stubEnv("S3_BUCKET", CONFIG.bucket);
      expect(() => new S3ObjectStore()).not.toThrow();
    });
  });

  describe("put", () => {
    it("sends PutObjectCommand with the key, body, and content type", async () => {
      const store = new S3ObjectStore(CONFIG);
      sendMock.mockResolvedValueOnce({});

      await store.put("a/b.json", "[1]", "application/json");

      expect(PutObjectCommandMock).toHaveBeenCalledWith({
        Bucket: CONFIG.bucket,
        Key: "a/b.json",
        Body: "[1]",
        ContentType: "application/json",
      });
      expect(sendMock).toHaveBeenCalledTimes(1);
    });
  });

  describe("get", () => {
    it("decodes the body via transformToString", async () => {
      const store = new S3ObjectStore(CONFIG);
      sendMock.mockResolvedValueOnce({
        Body: { transformToString: vi.fn().mockResolvedValue("[1]") },
      });

      expect(await store.get("a/b.json")).toBe("[1]");
      expect(GetObjectCommandMock).toHaveBeenCalledWith({
        Bucket: CONFIG.bucket,
        Key: "a/b.json",
      });
    });

    it("returns null on NoSuchKey", async () => {
      const store = new S3ObjectStore(CONFIG);
      const err = new Error("not found");
      err.name = "NoSuchKey";
      sendMock.mockRejectedValueOnce(err);

      expect(await store.get("a/b.json")).toBeNull();
    });

    it("returns null when response.Body is empty", async () => {
      const store = new S3ObjectStore(CONFIG);
      sendMock.mockResolvedValueOnce({});

      expect(await store.get("a/b.json")).toBeNull();
    });

    it("rethrows any other error", async () => {
      const store = new S3ObjectStore(CONFIG);
      sendMock.mockRejectedValueOnce(new Error("AccessDenied"));

      await expect(store.get("a/b.json")).rejects.toThrow("AccessDenied");
    });
  });

  describe("deleteMany", () => {
    it("sends one DeleteObjectsCommand with every key", async () => {
      const store = new S3ObjectStore(CONFIG);
      sendMock.mockResolvedValueOnce({});

      await store.deleteMany(["a/0.json", "a/1.json"]);

      expect(DeleteObjectsCommandMock).toHaveBeenCalledWith({
        Bucket: CONFIG.bucket,
        Delete: { Objects: [{ Key: "a/0.json" }, { Key: "a/1.json" }] },
      });
      expect(sendMock).toHaveBeenCalledTimes(1);
    });

    it("skips send when there are no keys", async () => {
      const store = new S3ObjectStore(CONFIG);

      await store.deleteMany([]);

      expect(sendMock).not.toHaveBeenCalled();
    });
  });
});
