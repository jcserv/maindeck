import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import pg from "pg";
import type { CdcConfig } from "#cdc/config";

const harnessDir = import.meta.dirname;
const cdcDir = path.dirname(path.dirname(harnessDir));
export const repoDir = path.dirname(path.dirname(cdcDir));
const dbtDir = path.join(repoDir, "dbt");
const composeFile = path.join(cdcDir, "docker-compose.yml");

const COMMAND_TIMEOUT_MS = 5 * 60_000;
const CYCLE_TIMEOUT_MS = 17 * 60_000;
const CATALOG_URL = "http://localhost:8181/v1";

export type Row = (string | null)[];
export type Warehouse = "clickhouse" | "duckdb";

interface RunOptions {
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  input?: string;
  timeoutMs?: number;
}

export interface Finished {
  code: number;
  output: string;
  stdout: string;
  seconds: number;
}

export interface IcebergSnapshot {
  "sequence-number": number;
  summary: Record<string, string>;
}

export function start(command: string, options: RunOptions = {}) {
  const startedAt = Date.now();
  const child = spawn(command, options.args ?? [], {
    cwd: options.cwd ?? repoDir,
    env: { ...process.env, ...options.env },
    detached: true,
    stdio: "pipe",
  });
  let output = "";
  let stdout = "";
  child.stdout.on("data", (chunk: Buffer) => {
    stdout += chunk.toString();
    output += chunk.toString();
  });
  child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
  child.stdin.on("error", () => {});
  child.stdin.end(options.input);

  // Signals the whole process group, as Ctrl-C in a terminal does.
  const signal = (name: "SIGINT" | "SIGKILL") => {
    if (child.pid && child.exitCode === null) process.kill(-child.pid, name);
  };
  const timers = [
    setTimeout(() => signal("SIGINT"), options.timeoutMs ?? COMMAND_TIMEOUT_MS),
    setTimeout(
      () => signal("SIGKILL"),
      (options.timeoutMs ?? COMMAND_TIMEOUT_MS) + 120_000,
    ),
  ];
  const finished = new Promise<Finished>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => {
      timers.forEach(clearTimeout);
      resolve({
        code: code ?? 1,
        output,
        stdout,
        seconds: Math.round((Date.now() - startedAt) / 1000),
      });
    });
  });
  return {
    finished,
    interrupt: () => signal("SIGINT"),
    kill: () => signal("SIGKILL"),
    output: () => output,
  };
}

export async function run(
  command: string,
  options: RunOptions = {},
): Promise<string> {
  const result = await start(command, options).finished;
  if (result.code !== 0) {
    throw new Error(
      `${command} ${(options.args ?? []).join(" ")} exited ${result.code}:\n${result.output.slice(-3000)}`,
    );
  }
  return result.stdout;
}

export async function waitFor(
  what: string,
  timeoutMs: number,
  check: () => Promise<boolean>,
  intervalMs = 1_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() >= deadline) {
      throw new Error(`Timed out after ${timeoutMs / 1000}s waiting for ${what}`);
    }
    await sleep(intervalMs);
  }
}

function createWarehouses(config: CdcConfig) {
  const env = {
    CDC_SOURCE: config.source,
    CDC_INSTANCE: config.instance ?? "",
    CDC_ICEBERG_NAMESPACE: config.icebergNamespace,
  };
  const duckdbFile = path.resolve(
    dbtDir,
    process.env["CDC_DUCKDB_PATH"] ?? "cdc.duckdb",
  );
  const schema = process.env["DBT_SCHEMA"] ?? `staging_${config.pipeline}`;

  async function clickhouse(text: string): Promise<Row[]> {
    const host = process.env["CDC_CLICKHOUSE_HOST"] ?? "localhost";
    const port = process.env["CDC_CLICKHOUSE_PORT"] ?? "8123";
    const response = await fetch(
      `http://${host}:${port}/?default_format=JSONCompactEachRow`,
      {
        method: "POST",
        headers: {
          "X-ClickHouse-User": process.env["CDC_CLICKHOUSE_USER"] ?? "maindeck",
          "X-ClickHouse-Key": process.env["CDC_CLICKHOUSE_PASSWORD"] ?? "",
        },
        body: text,
        signal: AbortSignal.timeout(120_000),
      },
    );
    const body = await response.text();
    if (!response.ok) throw new Error(`ClickHouse: ${body.slice(0, 500)}`);
    return body
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Row);
  }

  async function duckdb(
    queries: string[],
  ): Promise<({ rows: Row[] } | { error: string })[]> {
    return JSON.parse(
      await run("uv", {
        args: [
          "run",
          "-q",
          "--project",
          dbtDir,
          "python",
          path.join(harnessDir, "local_lake_query.py"),
          duckdbFile,
        ],
        input: JSON.stringify(queries),
      }),
    ) as ({ rows: Row[] } | { error: string })[];
  }

  function changeLog(warehouse: Warehouse, name: string): string {
    return warehouse === "clickhouse"
      ? `${process.env["CDC_CLICKHOUSE_LAKE_DATABASE"] ?? "raw"}.\`${config.icebergNamespace}.${name}\``
      : `${process.env["CDC_DUCKDB_LAKE_DATABASE"] ?? "raw"}.${config.icebergNamespace}.${name}`;
  }

  async function dbt(
    command: "run" | "test",
    testTables: { name: string; primaryKey: string[] }[],
  ): Promise<void> {
    let projectDir = dbtDir;
    if (testTables.length > 0) {
      projectDir = await fs.mkdtemp(path.join(os.tmpdir(), "cdc-dbt-"));
      for (const entry of [
        "dbt_project.yml",
        "profiles.yml",
        "macros",
        "models",
        "tests",
      ]) {
        await fs.cp(path.join(dbtDir, entry), path.join(projectDir, entry), {
          recursive: true,
        });
      }
      for (const { name, primaryKey } of testTables) {
        const changeLogName = `public_${name}`;
        await fs.writeFile(
          path.join(projectDir, "models/staging", `stg_${name}.sql`),
          `{{ config(meta={'primary_key': ${JSON.stringify(primaryKey)}}) }}\n{{ current_state(source('raw', '${changeLogName}')) }}\n`,
        );
        await fs.appendFile(
          path.join(projectDir, "models/staging/_sources.yml"),
          `      - name: ${changeLogName}\n        identifier: "{{ env_var('CDC_ICEBERG_NAMESPACE') ~ '.${changeLogName}' if target.type == 'clickhouse' else '${changeLogName}' }}"\n`,
        );
      }
    }
    try {
      for (const target of ["duckdb", "clickhouse"]) {
        await waitFor(`the DuckDB file lock for dbt ${command}`, 120_000, async () => {
          const result = await start("uv", {
            args: [
              "run",
              "-q",
              "--project",
              dbtDir,
              "dbt",
              command,
              "--target",
              target,
              "--project-dir",
              projectDir,
              "--profiles-dir",
              projectDir,
            ],
            cwd: dbtDir,
            env: { ...env, CDC_DUCKDB_PATH: duckdbFile, DBT_SCHEMA: schema },
          }).finished;
          if (result.code === 0) return true;
          if (result.output.includes("Could not set lock")) return false;
          throw new Error(
            `dbt ${command} --target ${target} failed:\n${result.output.slice(-3000)}`,
          );
        });
      }
    } finally {
      if (projectDir !== dbtDir) await fs.rm(projectDir, { recursive: true });
    }
  }

  async function dropView(name: string): Promise<void> {
    await clickhouse(`drop view if exists ${schema}.stg_${name}`);
    await run("uv", {
      args: [
        "run",
        "-q",
        "--project",
        dbtDir,
        "python",
        "-c",
        "import duckdb, sys; duckdb.connect(sys.argv[1]).execute(f'drop view if exists {sys.argv[2]}.{sys.argv[3]}')",
        duckdbFile,
        schema,
        `stg_${name}`,
      ],
    });
  }

  return { schema, clickhouse, duckdb, changeLog, dbt, dropView };
}

export function createStack(config: CdcConfig) {
  const env = {
    CDC_SOURCE: config.source,
    CDC_INSTANCE: config.instance ?? "",
    CDC_ICEBERG_NAMESPACE: config.icebergNamespace,
  };
  const pool = new pg.Pool({ ...adminLogin(config), max: 4 });

  async function sql(text: string): Promise<Row[]> {
    const result = await pool.query({ text, rowMode: "array" });
    return result.rows as Row[];
  }

  async function connect(): Promise<pg.Client> {
    const client = new pg.Client(adminLogin(config));
    await client.connect();
    return client;
  }

  async function psql(script: string): Promise<string> {
    const { host, port, database, user, password } = adminLogin(config);
    return run("psql", {
      args: ["-X", "-v", "ON_ERROR_STOP=1"],
      input: script,
      env: {
        PGHOST: host,
        PGPORT: String(port),
        PGDATABASE: database,
        PGUSER: user,
        PGPASSWORD: password,
      },
    });
  }

  async function compose(...args: string[]): Promise<string> {
    return run("docker", {
      args: ["compose", "-f", composeFile, "--profile", "debezium", ...args],
      env,
    });
  }

  async function debeziumContainer(): Promise<string | null> {
    return (await compose("ps", "-q", "--status", "running", "debezium")).trim() || null;
  }

  function wrapper(
    command: "cycle" | "daemon" | "resume" | "setup" | "status",
    extraEnv: Record<string, string> = {},
  ) {
    const mode = command === "daemon" ? "daemon" : "drain";
    return start("pnpm", {
      args: ["-s", "run", command === "setup" ? "setup:source" : command],
      cwd: cdcDir,
      env: { CDC_MODE: mode, ...extraEnv },
      timeoutMs: CYCLE_TIMEOUT_MS,
    });
  }

  async function catalog(
    method: "DELETE" | "GET",
    table: string,
  ): Promise<Record<string, unknown> | null> {
    const response = await fetch(
      `${CATALOG_URL}/namespaces/${config.icebergNamespace}/tables/${table}${method === "DELETE" ? "?purgeRequested=true" : ""}`,
      { method, signal: AbortSignal.timeout(30_000) },
    );
    if (response.status === 404) return null;
    const body = await response.text();
    if (!response.ok) throw new Error(`Catalog: ${body.slice(0, 500)}`);
    return body ? (JSON.parse(body) as Record<string, unknown>) : {};
  }

  return {
    ...createWarehouses(config),
    config,
    sql,
    connect,
    psql,
    compose,
    debeziumContainer,
    wrapper,
    dropIcebergTable: (table: string) => catalog("DELETE", table),
    async icebergSnapshots(table: string): Promise<IcebergSnapshot[]> {
      const loaded = (await catalog("GET", table)) as {
        metadata?: { snapshots?: IcebergSnapshot[] };
      } | null;
      return loaded?.metadata?.snapshots ?? [];
    },
    close: () => pool.end(),
  };
}

export type Stack = ReturnType<typeof createStack>;

function adminLogin(config: CdcConfig) {
  if (!config.admin) {
    throw new Error("The harness needs CDC_ADMIN_USER and CDC_ADMIN_PASSWORD");
  }
  return {
    host: config.wrapperAddress.host,
    port: config.wrapperAddress.port,
    database: config.database.name,
    user: config.admin.user,
    password: config.admin.password,
  };
}
