import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  createDuckDbClient,
  motherDuckConnection,
  runDuckDbQuery,
  type DuckDbRequest,
} from "../client.ts";

const Rows = z.array(z.object({ id: z.string() }));

describe("createDuckDbClient", () => {
  it("connects to MotherDuck without naming a database it could create", async () => {
    const requests: DuckDbRequest[] = [];
    const client = createDuckDbClient(motherDuckConnection("md-secret"), {
      timeoutMs: 1_000,
      run: async (request) => {
        requests.push(request);
        return "[]";
      },
    });
    await client.query(Rows, "SELECT 1");
    expect(requests).toEqual([
      {
        database: "md:",
        config: { motherduck_token: "md-secret" },
        setup: [],
        sql: "SELECT 1",
      },
    ]);
  });

  it("removes the secret from a failure", async () => {
    const client = createDuckDbClient(motherDuckConnection("md-secret"), {
      timeoutMs: 1_000,
      run: async () => {
        throw new Error("bad token md-secret");
      },
    });
    await expect(client.query(Rows, "SELECT 1")).rejects.toThrow("bad token ***");
  });
});

describe("runDuckDbQuery", () => {
  let directory: string;

  beforeEach(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), "duckdb-query-"));
  });

  afterEach(async () => {
    await fs.rm(directory, { recursive: true, force: true });
  });

  async function interpreter(body: string): Promise<string> {
    const file = path.join(directory, "python");
    await fs.writeFile(file, `#!/usr/bin/env node\nconst fs = require("node:fs");\n${body}\n`, {
      mode: 0o755,
    });
    return file;
  }

  const request: DuckDbRequest = {
    database: "md:",
    config: { motherduck_token: "md-secret" },
    setup: ["LOAD iceberg"],
    sql: "SELECT 1",
  };

  it("sends the request on stdin, so the secret is not in the process arguments", async () => {
    const python = await interpreter(`
      const [script, ...rest] = process.argv.slice(2);
      const source = fs.readFileSync(script, "utf8");
      const stdin = JSON.parse(fs.readFileSync(0, "utf8"));
      console.log(JSON.stringify({ isQueryScript: source.includes("import duckdb"), rest, stdin }));
    `);
    expect(JSON.parse(await runDuckDbQuery(python, request, 10_000))).toEqual({
      isQueryScript: true,
      rest: [],
      stdin: request,
    });
  });

  it("reports what the script wrote to stderr when it fails", async () => {
    const python = await interpreter(`
      fs.readFileSync(0);
      console.log("[]");
      console.error("Catalog Error: no such table");
      process.exitCode = 1;
    `);
    await expect(runDuckDbQuery(python, request, 10_000)).rejects.toThrow(
      "Catalog Error: no such table",
    );
  });

  it("reports the script's own error when it exits before reading the request", async () => {
    const python = await interpreter(`
      console.error("No module named duckdb");
      process.exitCode = 1;
    `);
    const unread = { ...request, sql: "x".repeat(4 * 1024 * 1024) };
    await expect(runDuckDbQuery(python, unread, 10_000)).rejects.toThrow(
      "No module named duckdb",
    );
  });

  it("kills a query that outlasts its timeout", async () => {
    const python = await interpreter("setInterval(() => {}, 1_000);");
    await expect(runDuckDbQuery(python, request, 200)).rejects.toMatchObject({
      killed: true,
      signal: "SIGTERM",
    });
  });
});
