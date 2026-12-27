import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import {
  runDuckDbQuery,
  type RunDuckDbQuery,
} from "@maindeck/client-motherduck/client";
import { readEndpointLastActiveAt } from "@maindeck/client-neon/client";
import { readR2Usage } from "@maindeck/client-r2/usage";
import { SpanStatusCode, trace } from "@opentelemetry/api";
import pg from "pg";
import {
  loadConfig,
  toContainerEnv,
  type CdcConfig,
  type NeonSettings,
} from "#cdc/config";
import { runDaemon } from "#cdc/daemon";
import {
  createDebeziumControl,
  parseExcludedColumns,
  stopOrphan,
  type RunCommand,
} from "#cdc/debezium";
import { runCycle } from "#cdc/drain";
import { loadEnvironment } from "./env.ts";
import { runExternalChecks, type NamedWarehouse } from "#cdc/external-checks";
import type { EndpointActivity } from "#cdc/gate";
import { acquireLock, readLockHolder } from "#cdc/lock";
import { checkLocal } from "#cdc/monitoring";
import { errorMessage, withCleanup } from "#cdc/runtime";
import { createSourceSession } from "#cdc/source";
import { createStateStore, type Alert } from "#cdc/state";
import {
  createClickHouseWarehouse,
  createDuckDbWarehouse,
} from "#cdc/warehouse";

const USAGE = "Usage: node apps/cdc/bin/run.ts <cycle|daemon|resume|setup|status>";
const COMMAND_TIMEOUT_MS = 5 * 60 * 1000;
const DATABASE_TIMEOUT_MS = 30_000;

const cdcDir = path.dirname(import.meta.dirname);
const execFileAsync = promisify(execFile);
const clock = {
  now: () => new Date(),
  sleep: (ms: number, signal: AbortSignal) => sleep(ms, undefined, { signal }),
};

function log(message: string): void {
  console.log(`${new Date().toISOString()} ${message}`);
}

function logAlert(alert: Alert): void {
  console.error(
    `${new Date().toISOString()} ALERT ${alert.check}: ${alert.message}`,
  );
}

const run: RunCommand = async (command, args, env) => {
  const { stdout } = await execFileAsync(command, args, {
    env,
    timeout: COMMAND_TIMEOUT_MS,
  });
  return stdout;
};

async function identifyProcess(pid: number): Promise<string | null> {
  try {
    const stdout = await run("ps", ["-o", "lstart=", "-p", String(pid)], {
      ...process.env,
      LC_ALL: "C",
      TZ: "UTC",
    });
    return stdout.trim();
  } catch (err) {
    if (err instanceof Error && "code" in err && err.code === 1) return null;
    throw err;
  }
}

function createDeps(config: CdcConfig) {
  return {
    clock,
    debezium: createDebeziumControl({
      composeFile: path.join(cdcDir, "docker-compose.yml"),
      env: (snapshotMode) => ({
        ...process.env,
        ...toContainerEnv(config, snapshotMode),
      }),
      clock,
      run,
    }),
    store: createStateStore(config.stateFile, config.neon),
    async openSource() {
      const client = new pg.Client({
        host: config.wrapperAddress.host,
        port: config.wrapperAddress.port,
        database: config.database.name,
        user: config.database.user,
        password: config.database.password,
        ssl: config.database.sslMode !== "disable",
        application_name: "maindeck-cdc-wrapper",
        connectionTimeoutMillis: DATABASE_TIMEOUT_MS,
        query_timeout: DATABASE_TIMEOUT_MS,
      });
      client.on("error", (err) => log(`Source connection: ${err.message}`));
      await client.connect();
      return createSourceSession(client, config);
    },
  };
}

type Deps = ReturnType<typeof createDeps>;

function assertMode(config: CdcConfig, mode: CdcConfig["mode"]): void {
  if (config.mode !== mode) {
    throw new Error(
      `This command needs CDC_MODE=${mode}, but the mode for ${config.source} is ${config.mode}`,
    );
  }
}

function lockFile(config: CdcConfig): string {
  return path.join(config.stateDir, "debezium.lock");
}

async function withLock(
  config: CdcConfig,
  deps: Deps,
  body: (signal: AbortSignal) => Promise<number>,
  busyExitCode = 0,
): Promise<number> {
  const controller = new AbortController();
  for (const name of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(name, () => controller.abort(new Error(`Received ${name}`)));
  }
  const lock = await acquireLock({
    file: lockFile(config),
    pid: process.pid,
    label: `${config.pipeline} ${config.mode}`,
    identify: identifyProcess,
  });
  if (!lock.acquired) {
    log(`Skipped: ${lock.holder.label} is running as pid ${lock.holder.pid}`);
    return busyExitCode;
  }
  return withCleanup(async () => {
    const orphanStopped = await stopOrphan(deps.debezium, logAlert);
    const exitCode = await body(controller.signal);
    return orphanStopped ? 1 : exitCode;
  }, lock.release);
}

function neonActivity(settings: NeonSettings): EndpointActivity {
  return {
    marginMs: settings.activityMarginMs,
    lastActiveAt: () => readEndpointLastActiveAt(settings),
  };
}

async function cycle(config: CdcConfig, deps: Deps): Promise<number> {
  assertMode(config, "drain");
  return withLock(config, deps, async (signal) => {
    const result = await runCycle({
      ...deps,
      activity: config.neon && neonActivity(config.neon),
      signal,
      log,
    });
    if (result.kind === "skipped") {
      log(`Skipped: ${result.reason}`);
      return 0;
    }
    log(`Drained through fence ${result.fence.id} at ${result.fence.lsn}`);
    result.alerts.forEach(logAlert);
    return result.alerts.length > 0 ? 1 : 0;
  });
}

async function daemon(config: CdcConfig, deps: Deps): Promise<number> {
  assertMode(config, "daemon");
  return withLock(config, deps, async (signal) => {
    await runDaemon({ ...deps, signal, onAlert: logAlert });
    return 0;
  });
}

async function resume(config: CdcConfig, deps: Deps): Promise<number> {
  return withLock(
    config,
    deps,
    async () => {
      const state = await deps.store.read();
      await deps.store.write({ ...state, consecutiveFailures: 0 });
      log(`Resumed ${config.pipeline}; the next cycle may start Debezium`);
      return 0;
    },
    1,
  );
}

async function setup(config: CdcConfig): Promise<number> {
  if (!config.admin) {
    throw new Error("setup needs CDC_ADMIN_USER and CDC_ADMIN_PASSWORD");
  }
  if (!process.env["CDC_EXCLUDED_TABLES"]) {
    throw new Error("setup needs CDC_EXCLUDED_TABLES from apps/cdc/config.env");
  }
  const output = await run(
    "psql",
    ["-X", "-v", "ON_ERROR_STOP=1", "-f", path.join(cdcDir, "sql/source-setup.sql")],
    {
      ...process.env,
      ...toContainerEnv(config),
      PGHOST: config.wrapperAddress.host,
      PGPORT: String(config.wrapperAddress.port),
      PGDATABASE: config.database.name,
      PGUSER: config.admin.user,
      PGPASSWORD: config.admin.password,
      PGSSLMODE: config.database.sslMode,
    },
  );
  log(`Source setup complete for ${config.source}\n${output}`);
  return 0;
}

const queryDuckDb: RunDuckDbQuery = async (request, timeoutMs) => {
  const python = path.join(cdcDir, ".venv/bin/python");
  if (!existsSync(python)) {
    throw new Error(`${python} is missing; run uv sync --project apps/cdc`);
  }
  return runDuckDbQuery(python, request, timeoutMs);
};

function openWarehouses(config: CdcConfig): NamedWarehouse[] {
  const { clickhouse, duckdb } = config.monitoring;
  const namespace = config.icebergNamespace;
  return [
    {
      name: "ClickHouse",
      warehouse: clickhouse.configured
        ? {
            configured: true,
            settings: createClickHouseWarehouse(clickhouse.settings, namespace),
          }
        : clickhouse,
    },
    {
      name:
        duckdb.configured && duckdb.settings.lake === "motherduck"
          ? "MotherDuck"
          : "DuckDB",
      warehouse: duckdb.configured
        ? {
            configured: true,
            settings: createDuckDbWarehouse(
              duckdb.settings,
              namespace,
              queryDuckDb,
            ),
          }
        : duckdb,
    },
  ];
}

async function status(config: CdcConfig, deps: Deps): Promise<number> {
  const state = await deps.store.read();
  const now = clock.now();
  const localAlerts = checkLocal(
    config.mode === "drain"
      ? {
          mode: "drain",
          state,
          now,
          cycleRunning:
            (await readLockHolder(lockFile(config), identifyProcess)) !== null,
        }
      : {
          mode: "daemon",
          state,
          now,
          debeziumFailure: await deps.debezium.findFailure(),
        },
  );
  const external = await runExternalChecks({
    mode: config.mode,
    state,
    now,
    warehouses: openWarehouses(config),
    excludedColumns: parseExcludedColumns(
      await readFile(
        path.join(cdcDir, "debezium/application.properties"),
        "utf8",
      ),
    ),
    r2: config.monitoring.r2,
    readR2Usage,
  });
  const alerts = [...localAlerts, ...external.alerts];
  const { sourceSchema: _, ...summary } = state;
  console.log(
    JSON.stringify(
      { source: config.source, mode: config.mode, ...summary },
      null,
      2,
    ),
  );
  external.notes.forEach((note) => console.log(note));
  alerts.forEach(logAlert);
  return alerts.length > 0 ? 1 : 0;
}

async function main(): Promise<number> {
  const command = process.argv[2];
  const commands = { cycle, daemon, resume, setup, status };
  if (!command || !Object.hasOwn(commands, command)) throw new Error(USAGE);
  loadEnvironment();
  const config = loadConfig(process.env);
  const runCommand = () =>
    commands[command as keyof typeof commands](config, createDeps(config));
  if (command === "daemon") return runCommand();
  return trace
    .getTracer("maindeck-cdc")
    .startActiveSpan(`cdc ${command}`, async (span) => {
      try {
        return await runCommand();
      } catch (err) {
        span.recordException(err instanceof Error ? err : String(err));
        span.setStatus({ code: SpanStatusCode.ERROR });
        throw err;
      } finally {
        span.end();
      }
    });
}

try {
  process.exitCode = await main();
} catch (err) {
  console.error(`${new Date().toISOString()} FAILED ${errorMessage(err)}`);
  process.exitCode = 1;
}
