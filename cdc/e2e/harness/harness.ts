import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { StateStore } from "#cdc/state";
import type { CapturedTable, Comparison } from "./compare";
import type { Finished, Row, Stack } from "./stack";

export const TEST_CARDS = "id between 900000 and 999999";
const TEST_TABLE_PREFIX = "cdc_test_";

export type TestCase =
  | { spec: string; proves: string; skip: string }
  | {
      spec: string;
      proves: string;
      knownFailure?: { reason: string; error: string };
      run(h: Harness): Promise<void>;
    };

interface Parts {
  stack: Stack;
  store: StateStore;
  repoDir: string;
  run: typeof import("./stack").run;
  waitFor: typeof import("./stack").waitFor;
  capturedTables(stack: Stack): Promise<CapturedTable[]>;
  compare(stack: Stack, lastFenceId: string | null): Promise<Comparison[]>;
  formatComparison(results: Comparison[]): string;
}

export function check(ok: boolean, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

function createSteps(parts: Parts) {
  const { stack, store } = parts;
  const { sql, clickhouse } = stack;

  function step(message: string): void {
    console.log(`  ${new Date().toISOString().slice(11, 19)} ${message}`);
  }

  async function count(query: string): Promise<number> {
    return Number((await sql(query))[0]?.[0]);
  }

  async function logCount(table: string, where = "1 = 1"): Promise<number> {
    const rows = await clickhouse(
      `select toString(count()) from ${stack.changeLog("clickhouse", table)} where ${where}`,
    );
    return Number(rows[0]?.[0]);
  }

  async function drain(): Promise<Finished> {
    const result = await stack.wrapper("cycle").finished;
    check(
      result.code === 0 && result.output.includes("Drained through fence"),
      `pnpm cdc:cycle did not drain (exit ${result.code}):\n${result.output.slice(-2000)}`,
    );
    step(`drained in ${result.seconds}s`);
    return result;
  }

  async function setup(): Promise<void> {
    const result = await stack.wrapper("setup").finished;
    check(result.code === 0, `pnpm cdc:setup failed:\n${result.output.slice(-2000)}`);
  }

  async function resume(): Promise<void> {
    const result = await stack.wrapper("resume").finished;
    check(result.code === 0, `pnpm cdc:resume failed:\n${result.output.slice(-2000)}`);
  }

  async function testTables() {
    return (await parts.capturedTables(stack))
      .filter(({ name }) => name.startsWith(TEST_TABLE_PREFIX))
      .map(({ name, primaryKey }) => ({ name, primaryKey }));
  }

  async function rebuildViews(): Promise<void> {
    const tables = await testTables();
    await stack.dbt("run", tables);
    await stack.dbt("test", tables);
  }

  async function compareAll(): Promise<Comparison[]> {
    return parts.compare(stack, (await store.read()).lastFence?.id ?? null);
  }

  async function expectEqual(): Promise<Comparison[]> {
    const results = await compareAll();
    const different = results.filter(({ problems }) => problems.length > 0);
    check(
      different.length === 0,
      `The warehouses differ from Postgres:\n${parts.formatComparison(different)}`,
    );
    const rows = results.reduce((total, { counts }) => total + counts.postgres, 0);
    step(`equal: ${results.length} tables, ${rows} rows, in Postgres, ClickHouse and DuckDB`);
    return results;
  }

  async function verify(): Promise<Comparison[]> {
    await rebuildViews();
    return expectEqual();
  }

  async function expectInViews(query: string, expected: Row[]): Promise<void> {
    const text = query.replaceAll("{schema}", stack.schema);
    const [duckdb] = await stack.duckdb([text]);
    const actual = {
      clickhouse: await clickhouse(text),
      duckdb: duckdb && "rows" in duckdb ? duckdb.rows : duckdb,
    };
    for (const [warehouse, rows] of Object.entries(actual)) {
      check(
        JSON.stringify(rows) === JSON.stringify(expected),
        `${warehouse}: ${query}\n  expected ${JSON.stringify(expected)}\n  got      ${JSON.stringify(rows)}`,
      );
    }
  }

  async function expectDifferent(table: string): Promise<void> {
    const problems = (await compareAll()).filter((result) => result.problems.length > 0);
    check(
      problems.length === 1 && parts.formatComparison(problems).includes(table),
      `Expected only ${table} to differ, got:\n${parts.formatComparison(problems)}`,
    );
    step(`${table} differs, as the spec says`);
  }

  return { step, count, logCount, drain, setup, resume, testTables, rebuildViews, compareAll, expectEqual, verify, expectInViews, expectDifferent };
}

function createRunbook({ stack, repoDir, run }: Parts) {
  async function runbookBlocks(
    section: number,
    table?: string,
  ): Promise<{ language: string; code: string }[]> {
    const runbook = await fs.readFile(
      path.join(repoDir, "docs/runbook/cdc.md"),
      "utf8",
    );
    const body = runbook.split(/^## (?=\d+\. )/m).find((part) => part.startsWith(`${section}. `));
    check(body !== undefined, `docs/runbook/cdc.md has no section ${section}`);
    return [...body.matchAll(/^( *)```(\w+)\n([\s\S]*?)^ *```$/gm)].map(
      ([, indent, language, code]) => ({
        language: language!,
        code: code!
          .replaceAll(new RegExp(`^${indent}`, "gm"), "")
          .replaceAll("<source>", stack.config.pipeline)
          .replaceAll("<table>", table ?? "<table>"),
      }),
    );
  }

  async function runRunbookBlock(
    block: { language: string; code: string } | undefined,
    language: string,
    contains: string,
  ): Promise<string> {
    check(
      block?.language === language && block.code.includes(contains),
      `Expected a ${language} block with "${contains}" in the runbook, found:\n${block?.code}`,
    );
    return language === "sql"
      ? stack.psql(block.code)
      : run("bash", { args: ["-euo", "pipefail", "-c", block.code] });
  }

  return { runbookBlocks, runRunbookBlock };
}

export function createHarness(parts: Parts) {
  const { stack, store, waitFor } = parts;
  const { sql, clickhouse } = stack;
  const steps = createSteps(parts);
  const { step, count, drain, setup, resume, testTables } = steps;
  let nextWriterId = 910_000;

  async function dropTestTable(name: string): Promise<void> {
    const exists = await count(
      `select count(*) from pg_tables where schemaname = 'public' and tablename = '${name}'`,
    );
    if (exists) {
      await sql(`drop table public.${name}`);
      await stack.dropIcebergTable(`public_${name}`);
      // Changes still in the WAL recreate the Iceberg table, so it is dropped again below.
      await drain();
    }
    await stack.dropIcebergTable(`public_${name}`);
    await stack.dropView(name);
  }

  async function withTestTable(
    name: string,
    definition: string,
    body: (table: string) => Promise<void>,
    beforeSetup?: string,
  ): Promise<void> {
    const table = `${TEST_TABLE_PREFIX}${name}`;
    await dropTestTable(table);
    await sql(`create table public.${table} (${definition})`);
    await cleanUpAfter(
      async () => {
        if (beforeSetup) await sql(beforeSetup);
        await setup();
        await body(table);
      },
      () => dropTestTable(table),
    );
  }

  async function cleanUpAfter(
    body: () => Promise<void>,
    cleanUp: () => Promise<unknown>,
  ): Promise<void> {
    try {
      await body();
    } catch (err) {
      await cleanUp().catch((cleanUpError: unknown) =>
        step(`cleanup also failed: ${String(cleanUpError).slice(0, 300)}`),
      );
      throw err;
    }
    await cleanUp();
  }

  async function deleteTestRows(): Promise<void> {
    await sql("delete from ingest_deck_failure where source = 'cdc-test'");
    await sql(`delete from "user" where id like 'cdc-test-%'`);
    await sql(`delete from card where ${TEST_CARDS}`);
  }

  async function insertCards(first: number, last: number): Promise<void> {
    await sql(`
      insert into card (id, name, name_slug, main_type, oracle_text, colors, legalities, cmc, updated_at)
      select n, 'CDC test ' || n, 'cdc-test-' || n, 'Creature', 'v0', array['W', 'U'],
        '{"modern": "legal"}', 2.5, now()
      from generate_series(${first}, ${last}) n`);
  }

  async function startWriter(intervalMs: number) {
    const client = await stack.connect();
    let stopped = false;
    let written = 0;
    const loop = (async () => {
      while (!stopped) {
        const id = nextWriterId;
        nextWriterId += 1;
        await client.query(
          `insert into card (id, name, name_slug, main_type, oracle_text, updated_at)
           values (${id}, 'CDC test ${id}', 'cdc-test-${id}', 'Creature', 'v0', now())`,
        );
        await client.query("begin");
        for (const text of ["a", "b", "final"]) {
          await client.query(
            `update card set oracle_text = '${text} ${id}', updated_at = now() where id = ${id}`,
          );
        }
        await client.query("commit");
        await client.query(`delete from card where id = ${id - 3}`);
        written += 1;
        await sleep(intervalMs);
      }
    })();
    loop.catch(() => {});
    return {
      async stop(): Promise<number> {
        stopped = true;
        try {
          await loop;
        } finally {
          await client.end();
        }
        return written;
      },
    };
  }

  async function sendBackfill(tables: string[]): Promise<string> {
    const startedAt = (await sql("select now()::text"))[0]![0]!;
    await sql(`
      insert into cdc.signal (id, type, data) values (gen_random_uuid()::text, 'execute-snapshot',
        '${JSON.stringify({ "data-collections": tables.map((table) => `public.${table}`), type: "incremental" })}')`);
    return startedAt;
  }

  async function backfillArrived(table: string, since: string): Promise<boolean> {
    const keys = (await parts.capturedTables(stack)).find(
      ({ schema, name }) => schema === "public" && name === table,
    )!.primaryKey;
    const [expected] = await sql(`select count(*)::text from public.${table}`);
    const found = await clickhouse(`
      select toString(uniqExact(${keys.join(", ")}))
      from ${stack.changeLog("clickhouse", `public_${table}`)}
      where __source_snapshot = 'incremental'
        and __ts_ms > parseDateTime64BestEffort('${since}', 6)`).catch((err: unknown) => {
      if (String(err).includes("__source_snapshot")) return [["0"]];
      throw err;
    });
    return Number(found[0]?.[0]) >= Number(expected?.[0]);
  }

  async function backfill(...tables: string[]): Promise<void> {
    const since = await sendBackfill(tables);
    for (let cycle = 1; cycle <= 5; cycle += 1) {
      await drain();
      const arrived = await Promise.all(tables.map((table) => backfillArrived(table, since)));
      if (arrived.every(Boolean)) {
        step(`backfill of ${tables.join(", ")} arrived after ${cycle} cycle(s)`);
        // The snapshot writes its own cdc.signal rows, which can land after the fence.
        await drain();
        return;
      }
    }
    throw new Error(`The backfill of ${tables.join(", ")} did not arrive in 5 cycles`);
  }

  async function changeToIncompatibleType(table: string): Promise<void> {
    await sql(`
      alter table ${table} alter column value type int using value::int;
      insert into ${table} values (4, 40)`);
  }

  async function waitForEngineFailure(since: string, timeoutMs: number): Promise<void> {
    await waitFor("the sink to reject the type change", timeoutMs, async () =>
      (await stack.compose("logs", "--no-color", "--since", since, "debezium")).includes(
        "Cannot change column type",
      ),
    );
    step("the sink rejected the type change");
  }

  async function prepare(): Promise<void> {
    if (await stack.debeziumContainer()) await stack.compose("stop", "debezium");
    if ((await store.read()).consecutiveFailures > 0) await resume();
    for (const { name } of await testTables()) await dropTestTable(name);
    await deleteTestRows();
  }

  return {
    ...stack,
    ...steps,
    ...createRunbook(parts),
    store,
    check: (ok: boolean, message: string): void => check(ok, message),
    waitFor,
    sleep,
    withTestTable,
    cleanUpAfter,
    deleteTestRows,
    insertCards,
    startWriter,
    sendBackfill,
    backfillArrived,
    backfill,
    changeToIncompatibleType,
    waitForEngineFailure,
    prepare,
  };
}

export type Harness = ReturnType<typeof createHarness>;
