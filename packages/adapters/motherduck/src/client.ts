import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import type { z } from "zod";

const QUERY_SCRIPT = path.join(import.meta.dirname, "duckdb-query.py");
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

const execFileAsync = promisify(execFile);

export interface DuckDbRequest {
  database: string;
  config: Record<string, string>;
  setup: string[];
  sql: string;
}

export interface DuckDbConnection extends Omit<DuckDbRequest, "sql"> {
  secret: string;
}

export type RunDuckDbQuery = (
  request: DuckDbRequest,
  timeoutMs: number,
) => Promise<string>;

interface DuckDbClient {
  query<T>(rows: z.ZodType<T>, sql: string): Promise<T>;
}

export function motherDuckConnection(token: string): DuckDbConnection {
  return {
    database: "md:",
    config: { motherduck_token: token },
    setup: [],
    secret: token,
  };
}

export function createDuckDbClient(
  { secret, ...connection }: DuckDbConnection,
  { run, timeoutMs }: { run: RunDuckDbQuery; timeoutMs: number },
): DuckDbClient {
  return {
    async query(rows, sql) {
      let output: string;
      try {
        output = await run({ ...connection, sql }, timeoutMs);
      } catch (err) {
        throw new Error(String(err).replaceAll(secret, "***"));
      }
      return rows.parse(JSON.parse(output));
    },
  };
}

export async function runDuckDbQuery(
  python: string,
  request: DuckDbRequest,
  timeoutMs: number,
): Promise<string> {
  const query = execFileAsync(python, [QUERY_SCRIPT], {
    timeout: timeoutMs,
    maxBuffer: MAX_OUTPUT_BYTES,
  });
  query.child.stdin?.on("error", () => {});
  query.child.stdin?.end(JSON.stringify(request));
  return (await query).stdout;
}
