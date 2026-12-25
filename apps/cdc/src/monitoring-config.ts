import type { ClickHouseConnection } from "@maindeck/adapter-clickhouse/client";
import type { R2BucketSettings } from "@maindeck/adapter-r2/usage";
import { z } from "zod";

export type Configured<T> =
  | { configured: true; settings: T }
  | { configured: false; reason: string };

export interface ClickHouseSettings extends ClickHouseConnection {
  lakeDatabase: string;
}

export type DuckDbSettings = { lakeDatabase: string } & (
  | { lake: "motherduck"; token: string }
  | { lake: "local"; s3KeyId: string; s3Secret: string }
  | { lake: "basin"; catalogUri: string; warehouse: string; token: string }
);

export interface R2UsageSettings extends R2BucketSettings {
  maxStorageBytes: number;
  maxClassAOperations: number;
}

export interface MonitoringConfig {
  clickhouse: Configured<ClickHouseSettings>;
  duckdb: Configured<DuckDbSettings>;
  r2: Configured<R2UsageSettings> | null;
}

const BASIN_URI =
  /^https:\/\/catalog\.cloudflarestorage\.com\/([^/]+)\/([^/]+)\/?$/;
const BYTES_PER_GB = 1e9;

export const monitoringShape = {
  CDC_CLICKHOUSE_HOST: z.string().default("localhost"),
  CDC_CLICKHOUSE_PORT: z.coerce.number().int().min(1).max(65_535).default(8123),
  CDC_CLICKHOUSE_USER: z.string().default("maindeck"),
  CDC_CLICKHOUSE_PASSWORD: z.string().optional(),
  CDC_CLICKHOUSE_SECURE: z.stringbool().default(false),
  CDC_CLICKHOUSE_LAKE_DATABASE: z.string().default("raw"),
  CDC_DUCKDB_LAKE_DATABASE: z.string().default("raw"),
  CDC_LOCAL_S3_KEY_ID: z.string().default("maindeck"),
  CDC_LOCAL_S3_SECRET: z.string().optional(),
  MOTHERDUCK_TOKEN: z.string().optional(),
  MOTHERDUCK_DATABASE: z.string().optional(),
  CDC_CLOUDFLARE_ANALYTICS_TOKEN: z.string().optional(),
  CDC_R2_MAX_STORAGE_GB: z.coerce.number().positive().default(8),
  CDC_R2_MAX_CLASS_A_OPERATIONS: z.coerce
    .number()
    .int()
    .positive()
    .default(700_000),
};

type MonitoringEnv = z.infer<z.ZodObject<typeof monitoringShape>> & {
  CDC_CATALOG: "local" | "basin";
  CDC_CATALOG_URI?: string | undefined;
  CDC_CATALOG_WAREHOUSE?: string | undefined;
  CDC_CATALOG_READ_TOKEN?: string | undefined;
};

export function toMonitoringConfig(env: MonitoringEnv): MonitoringConfig {
  return {
    clickhouse: clickhouse(env),
    duckdb: duckdb(env),
    r2: env.CDC_CATALOG === "basin" ? r2(env) : null,
  };
}

function notConfigured(reason: string): { configured: false; reason: string } {
  return { configured: false, reason };
}

function clickhouse(env: MonitoringEnv): Configured<ClickHouseSettings> {
  if (!env.CDC_CLICKHOUSE_PASSWORD) {
    return notConfigured("CDC_CLICKHOUSE_PASSWORD is not set");
  }
  const scheme = env.CDC_CLICKHOUSE_SECURE ? "https" : "http";
  return {
    configured: true,
    settings: {
      url: `${scheme}://${env.CDC_CLICKHOUSE_HOST}:${env.CDC_CLICKHOUSE_PORT}/`,
      user: env.CDC_CLICKHOUSE_USER,
      password: env.CDC_CLICKHOUSE_PASSWORD,
      lakeDatabase: env.CDC_CLICKHOUSE_LAKE_DATABASE,
    },
  };
}

function duckdb(env: MonitoringEnv): Configured<DuckDbSettings> {
  const lakeDatabase = env.CDC_DUCKDB_LAKE_DATABASE;
  if (env.MOTHERDUCK_TOKEN || env.MOTHERDUCK_DATABASE) {
    return env.MOTHERDUCK_TOKEN && env.MOTHERDUCK_DATABASE
      ? {
          configured: true,
          settings: {
            lake: "motherduck",
            lakeDatabase,
            token: env.MOTHERDUCK_TOKEN,
          },
        }
      : notConfigured(
          "MOTHERDUCK_TOKEN and MOTHERDUCK_DATABASE must be set together",
        );
  }
  if (env.CDC_CATALOG === "local") {
    return env.CDC_LOCAL_S3_SECRET
      ? {
          configured: true,
          settings: {
            lake: "local",
            lakeDatabase,
            s3KeyId: env.CDC_LOCAL_S3_KEY_ID,
            s3Secret: env.CDC_LOCAL_S3_SECRET,
          },
        }
      : notConfigured("CDC_LOCAL_S3_SECRET is not set");
  }
  return env.CDC_CATALOG_URI &&
    env.CDC_CATALOG_WAREHOUSE &&
    env.CDC_CATALOG_READ_TOKEN
    ? {
        configured: true,
        settings: {
          lake: "basin",
          lakeDatabase,
          catalogUri: env.CDC_CATALOG_URI,
          warehouse: env.CDC_CATALOG_WAREHOUSE,
          token: env.CDC_CATALOG_READ_TOKEN,
        },
      }
    : notConfigured(
        "CDC_CATALOG_URI, CDC_CATALOG_WAREHOUSE and CDC_CATALOG_READ_TOKEN must all be set",
      );
}

function r2(env: MonitoringEnv): Configured<R2UsageSettings> {
  if (!env.CDC_CLOUDFLARE_ANALYTICS_TOKEN) {
    return notConfigured("CDC_CLOUDFLARE_ANALYTICS_TOKEN is not set");
  }
  const [, accountId, bucket] = BASIN_URI.exec(env.CDC_CATALOG_URI ?? "") ?? [];
  if (!accountId || !bucket) {
    return notConfigured(
      "CDC_CATALOG_URI is not https://catalog.cloudflarestorage.com/<account-id>/<bucket>",
    );
  }
  return {
    configured: true,
    settings: {
      accountId,
      bucket,
      token: env.CDC_CLOUDFLARE_ANALYTICS_TOKEN,
      maxStorageBytes: env.CDC_R2_MAX_STORAGE_GB * BYTES_PER_GB,
      maxClassAOperations: env.CDC_R2_MAX_CLASS_A_OPERATIONS,
    },
  };
}
