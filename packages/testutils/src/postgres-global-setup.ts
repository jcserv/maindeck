import { execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import pg from "pg";
import type { TestProject } from "vitest/node";
import {
  databaseNameOf,
  maintenanceDatabaseUrl,
  WORKSPACE_ROOT,
} from "./test-database";

const TEST_RUN_LOCK_NAMESPACE = 4_242;
const TEST_RUN_LOCK_POLL_MS = 500;

type HeldLock = { client: Promise<pg.Client>; holders: number };

const HELD_LOCKS_KEY = Symbol.for("maindeck.testRunLocks");

type ProcessWithHeldLocks = typeof globalThis & {
  [HELD_LOCKS_KEY]?: Map<string, HeldLock>;
};

const processGlobals: ProcessWithHeldLocks = globalThis;
const heldLocks = (processGlobals[HELD_LOCKS_KEY] ??= new Map<
  string,
  HeldLock
>());

function run(command: string, args: string[], env: NodeJS.ProcessEnv = {}) {
  execFileSync(command, args, {
    cwd: WORKSPACE_ROOT,
    stdio: "inherit",
    env: { ...process.env, ...env },
  });
}

async function tryRunLock(
  client: pg.Client,
  databaseName: string,
): Promise<boolean> {
  const { rows } = await client.query<{ locked: boolean }>(
    "SELECT pg_try_advisory_lock($1, hashtext($2)) AS locked",
    [TEST_RUN_LOCK_NAMESPACE, databaseName],
  );
  return rows[0]?.locked === true;
}

async function connectHoldingRunLock(databaseUrl: string): Promise<pg.Client> {
  const databaseName = databaseNameOf(databaseUrl);
  const client = new pg.Client({
    connectionString: maintenanceDatabaseUrl(databaseUrl),
  });
  await client.connect();
  if (await tryRunLock(client, databaseName)) return client;
  console.log(
    `Waiting for another Postgres-backed test run on ${databaseName} to finish.`,
  );
  do {
    await sleep(TEST_RUN_LOCK_POLL_MS);
  } while (!(await tryRunLock(client, databaseName)));
  return client;
}

async function acquireRunLock(databaseUrl: string): Promise<void> {
  const held = heldLocks.get(databaseUrl) ?? {
    client: connectHoldingRunLock(databaseUrl),
    holders: 0,
  };
  held.holders += 1;
  heldLocks.set(databaseUrl, held);
  await held.client;
}

async function releaseRunLock(databaseUrl: string): Promise<void> {
  const held = heldLocks.get(databaseUrl);
  if (!held) return;
  held.holders -= 1;
  if (held.holders > 0) return;
  heldLocks.delete(databaseUrl);
  await (await held.client).end();
}

export default async function setup(
  project: TestProject,
): Promise<() => Promise<void>> {
  const databaseUrl = project.config.env["DATABASE_URL"];
  if (!databaseUrl) {
    throw new Error(
      `Vitest project "${project.name}" uses the Postgres global setup but sets no test.env.DATABASE_URL.`,
    );
  }
  run("docker", ["compose", "up", "--detach", "--wait", "postgres"]);
  await acquireRunLock(databaseUrl);
  try {
    run("pnpm", ["--filter", "@maindeck/db", "migrate:deploy"], {
      DATABASE_URL: databaseUrl,
    });
  } catch (error) {
    await releaseRunLock(databaseUrl);
    throw error;
  }
  return () => releaseRunLock(databaseUrl);
}
