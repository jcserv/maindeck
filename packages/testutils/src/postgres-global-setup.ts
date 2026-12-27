import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import type { TestProject } from "vitest/node";

const WORKSPACE_ROOT = resolve(import.meta.dirname, "../../..");

function run(command: string, args: string[], env: NodeJS.ProcessEnv = {}) {
  execFileSync(command, args, {
    cwd: WORKSPACE_ROOT,
    stdio: "inherit",
    env: { ...process.env, ...env },
  });
}

export default function setup(project: TestProject): void {
  const databaseUrl = project.config.env["DATABASE_URL"];
  if (!databaseUrl) {
    throw new Error(
      `Vitest project "${project.name}" uses the Postgres global setup but sets no test.env.DATABASE_URL.`,
    );
  }
  run("docker", ["compose", "up", "--detach", "--wait", "postgres"]);
  run("pnpm", ["--filter", "@maindeck/db", "migrate:deploy"], {
    DATABASE_URL: databaseUrl,
  });
}
