import { S3ObjectStore } from "@maindeck/client-s3/client";
import { VercelBlobObjectStore } from "@maindeck/client-vercel-blob/client";
import { getEnv, type StagingDriver } from "@maindeck/utils/env";
import { LocalFsStorage } from "./local";
import { ObjectStoreBatchStorage } from "./object-store";
import type { BatchStorage } from "./types";

export function getBatchStorage<T>(namespace: string): BatchStorage<T> {
  const env = getEnv();
  const driver: StagingDriver =
    env.STAGING_DRIVER ?? (env.IS_VERCEL ? "blob" : "local");
  switch (driver) {
    case "local":
      return new LocalFsStorage<T>(namespace);
    case "blob":
      return new ObjectStoreBatchStorage<T>(new VercelBlobObjectStore(), namespace);
    case "s3":
      return new ObjectStoreBatchStorage<T>(new S3ObjectStore(), namespace);
  }
}
