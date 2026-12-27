import { existsSync } from "node:fs";
import path from "node:path";
import { resolveFromInvocation } from "#cdc/files";

const cdcDir = path.dirname(import.meta.dirname);

export function loadEnvironment(): void {
  const envFile = process.env["CDC_ENV_FILE"];
  if (envFile) process.loadEnvFile(resolveFromInvocation(envFile));
  else if (existsSync(path.join(cdcDir, ".env"))) {
    process.loadEnvFile(path.join(cdcDir, ".env"));
  }
  process.loadEnvFile(path.join(cdcDir, "config.env"));
}
