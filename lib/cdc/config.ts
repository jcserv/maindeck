import os from "node:os";
import path from "node:path";
import { z } from "zod";
import type { SnapshotMode } from "#cdc/debezium";

type CdcSource = "docker" | "neon";
type CdcMode = "daemon" | "drain";
type CdcCatalog = "local" | "basin";

const MAX_WAIT_MS: Record<CdcMode, number> = {
  daemon: 300_000,
  drain: 10_000,
};

export interface NeonSettings {
  apiKey: string;
  projectId: string;
  endpointId: string;
  activityMarginMs: number;
}

export interface CdcConfig {
  source: CdcSource;
  mode: CdcMode;
  database: {
    host: string;
    port: number;
    name: string;
    user: string;
    password: string;
    sslMode: "disable" | "require" | "verify-full";
  };
  wrapperAddress: { host: string; port: number };
  admin: { user: string; password: string } | null;
  neon: NeonSettings | null;
  slotName: string;
  publicationName: string;
  offsetFile: string;
  catalog: CdcCatalog;
  icebergNamespace: string;
  maxWaitMs: number;
  stateDir: string;
}

const required = z.string({ error: "is required but missing" });
const port = z.coerce
  .number<string>({ error: "must be a port number" })
  .int()
  .min(1)
  .max(65_535);

const forbiddenOnNeon = z
  .undefined({
    error:
      "must not be set when CDC_SOURCE is neon; the wrapper and Debezium must reach the same database",
  })
  .optional();

const commonShape = {
  CDC_MODE: z.enum(["daemon", "drain"]).optional(),
  CDC_SOURCE_HOST: required,
  CDC_SOURCE_PORT: required.pipe(port),
  CDC_SOURCE_DB: required,
  CDC_SOURCE_USER: required,
  CDC_SOURCE_PASSWORD: required,
  CDC_SOURCE_SSLMODE: z.enum(["disable", "require", "verify-full"]),
  CDC_WRAPPER_HOST: z.string().optional(),
  CDC_WRAPPER_PORT: port.optional(),
  CDC_ADMIN_USER: z.string().optional(),
  CDC_ADMIN_PASSWORD: z.string().optional(),
  CDC_CATALOG: z.enum(["local", "basin"]).default("local"),
  CDC_STATE_DIR: z
    .string()
    .default("~/.local/state/maindeck-cdc")
    .transform((dir) =>
      dir.startsWith("~/") ? path.join(os.homedir(), dir.slice(2)) : dir,
    ),
};

const EnvSchema = z
  .discriminatedUnion("CDC_SOURCE", [
    z.object({ CDC_SOURCE: z.literal("docker"), ...commonShape }),
    z.object({
      CDC_SOURCE: z.literal("neon"),
      ...commonShape,
      CDC_SOURCE_HOST: required.refine(
        (host) => !host.split(".")[0]?.endsWith("-pooler"),
        "must be the direct host; pooled connections do not support logical replication",
      ),
      CDC_WRAPPER_HOST: forbiddenOnNeon,
      CDC_WRAPPER_PORT: forbiddenOnNeon,
      CDC_ALLOW_NEON_LOCAL_CATALOG: z.stringbool().default(false),
      CDC_NEON_API_KEY: required,
      CDC_NEON_PROJECT_ID: required,
      CDC_NEON_ENDPOINT_ID: required,
      CDC_NEON_ACTIVITY_MARGIN_SECONDS: z.coerce.number().min(0).default(60),
    }),
  ])
  .superRefine((env, ctx) => {
    if (Boolean(env.CDC_ADMIN_USER) !== Boolean(env.CDC_ADMIN_PASSWORD)) {
      ctx.addIssue({
        code: "custom",
        message: "CDC_ADMIN_USER and CDC_ADMIN_PASSWORD must be set together",
      });
    }
    if (
      env.CDC_SOURCE === "neon" &&
      env.CDC_CATALOG !== "basin" &&
      !env.CDC_ALLOW_NEON_LOCAL_CATALOG
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["CDC_CATALOG"],
        message:
          "must be basin when CDC_SOURCE is neon; for a rehearsal, set CDC_ALLOW_NEON_LOCAL_CATALOG=true",
      });
    }
  });

export function loadConfig(
  rawEnv: Readonly<Record<string, string | undefined>>,
): CdcConfig {
  const result = EnvSchema.safeParse(
    Object.fromEntries(Object.entries(rawEnv).filter(([, value]) => value)),
  );
  if (!result.success) {
    const problems = result.error.issues.map((issue) =>
      [...issue.path, issue.message].join(" "),
    );
    throw new Error(`Invalid CDC configuration: ${problems.join("; ")}`);
  }

  const env = result.data;
  const mode =
    env.CDC_MODE ?? (env.CDC_SOURCE === "docker" ? "daemon" : "drain");
  return {
    source: env.CDC_SOURCE,
    mode,
    database: {
      host: env.CDC_SOURCE_HOST,
      port: env.CDC_SOURCE_PORT,
      name: env.CDC_SOURCE_DB,
      user: env.CDC_SOURCE_USER,
      password: env.CDC_SOURCE_PASSWORD,
      sslMode: env.CDC_SOURCE_SSLMODE,
    },
    wrapperAddress: {
      host: env.CDC_WRAPPER_HOST ?? env.CDC_SOURCE_HOST,
      port: env.CDC_WRAPPER_PORT ?? env.CDC_SOURCE_PORT,
    },
    admin:
      env.CDC_ADMIN_USER && env.CDC_ADMIN_PASSWORD
        ? { user: env.CDC_ADMIN_USER, password: env.CDC_ADMIN_PASSWORD }
        : null,
    neon:
      env.CDC_SOURCE === "neon"
        ? {
            apiKey: env.CDC_NEON_API_KEY,
            projectId: env.CDC_NEON_PROJECT_ID,
            endpointId: env.CDC_NEON_ENDPOINT_ID,
            activityMarginMs: env.CDC_NEON_ACTIVITY_MARGIN_SECONDS * 1000,
          }
        : null,
    slotName: `maindeck_cdc_${env.CDC_SOURCE}`,
    publicationName: `maindeck_cdc_${env.CDC_SOURCE}`,
    offsetFile: `offsets-${env.CDC_SOURCE}.dat`,
    catalog: env.CDC_CATALOG,
    icebergNamespace: `maindeck_${env.CDC_SOURCE}`,
    maxWaitMs: MAX_WAIT_MS[mode],
    stateDir: env.CDC_STATE_DIR,
  };
}

export function toContainerEnv(
  config: CdcConfig,
  snapshotMode: SnapshotMode = "initial",
) {
  return {
    CDC_SOURCE: config.source,
    CDC_SOURCE_HOST: config.database.host,
    CDC_SOURCE_PORT: String(config.database.port),
    CDC_SOURCE_DB: config.database.name,
    CDC_SOURCE_USER: config.database.user,
    CDC_SOURCE_PASSWORD: config.database.password,
    CDC_SOURCE_SSLMODE: config.database.sslMode,
    CDC_SLOT_NAME: config.slotName,
    CDC_PUBLICATION_NAME: config.publicationName,
    CDC_OFFSET_FILE: config.offsetFile,
    CDC_SNAPSHOT_MODE: snapshotMode,
    CDC_CATALOG: config.catalog,
    CDC_ICEBERG_NAMESPACE: config.icebergNamespace,
    CDC_MAX_WAIT_MS: String(config.maxWaitMs),
  };
}
