import { beforeEach, describe, expect, it, vi } from "vitest";
import { S3ObjectStore } from "@maindeck/client-s3/client";
import { VercelBlobObjectStore } from "@maindeck/client-vercel-blob/client";
import { getBatchStorage } from "../index";
import { LocalFsStorage } from "../local";
import { ObjectStoreBatchStorage } from "../object-store";

function storeOf(storage: unknown): unknown {
  expect(storage).toBeInstanceOf(ObjectStoreBatchStorage);
  return (storage as ObjectStoreBatchStorage<unknown>).store;
}

describe("getBatchStorage", () => {
  beforeEach(() => {
    vi.stubEnv("STAGING_DRIVER", "");
    vi.stubEnv("VERCEL", "");
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", "");
    vi.stubEnv("S3_REGION", "");
    vi.stubEnv("S3_ENDPOINT", "");
    vi.stubEnv("S3_ACCESS_KEY_ID", "");
    vi.stubEnv("S3_SECRET_ACCESS_KEY", "");
    vi.stubEnv("S3_BUCKET", "");
  });

  it("returns LocalFsStorage when STAGING_DRIVER=local", () => {
    vi.stubEnv("STAGING_DRIVER", "local");
    expect(getBatchStorage("scryfall")).toBeInstanceOf(LocalFsStorage);
  });

  it("returns Vercel Blob staging when STAGING_DRIVER=blob and token is set", () => {
    vi.stubEnv("STAGING_DRIVER", "blob");
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", "vercel_blob_rw_test");
    expect(storeOf(getBatchStorage("scryfall"))).toBeInstanceOf(VercelBlobObjectStore);
  });

  it("throws a clear error when STAGING_DRIVER=blob and token is missing", () => {
    vi.stubEnv("STAGING_DRIVER", "blob");
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", "");
    expect(() => getBatchStorage("scryfall")).toThrow(/BLOB_READ_WRITE_TOKEN/);
  });

  it("returns S3 staging when STAGING_DRIVER=s3 and env is fully set", () => {
    vi.stubEnv("STAGING_DRIVER", "s3");
    vi.stubEnv("S3_REGION", "auto");
    vi.stubEnv("S3_ENDPOINT", "https://acct.r2.cloudflarestorage.com");
    vi.stubEnv("S3_ACCESS_KEY_ID", "AKIA-test");
    vi.stubEnv("S3_SECRET_ACCESS_KEY", "secret-test");
    vi.stubEnv("S3_BUCKET", "maindeck-test");
    expect(storeOf(getBatchStorage("scryfall"))).toBeInstanceOf(S3ObjectStore);
  });

  it("throws a clear error when STAGING_DRIVER=s3 and required env is missing", () => {
    vi.stubEnv("STAGING_DRIVER", "s3");
    expect(() => getBatchStorage("scryfall")).toThrow(/S3_REGION/);
  });

  it("defaults to Vercel Blob staging when VERCEL=1 and token is set", () => {
    vi.stubEnv("STAGING_DRIVER", undefined);
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", "vercel_blob_rw_test");
    expect(storeOf(getBatchStorage("scryfall"))).toBeInstanceOf(VercelBlobObjectStore);
  });

  it("defaults to LocalFsStorage when both unset", () => {
    vi.stubEnv("STAGING_DRIVER", undefined);
    vi.stubEnv("VERCEL", undefined);
    expect(getBatchStorage("scryfall")).toBeInstanceOf(LocalFsStorage);
  });

  it("throws for unknown driver values", () => {
    vi.stubEnv("STAGING_DRIVER", "weird");
    expect(() => getBatchStorage("scryfall")).toThrow(/STAGING_DRIVER must be/);
  });
});
