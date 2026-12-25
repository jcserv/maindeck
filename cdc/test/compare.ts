import { createHash } from "node:crypto";
import type { Row, Stack, Warehouse } from "./stack";

const SAMPLE_SIZE = 5;
const WAREHOUSES: Warehouse[] = ["clickhouse", "duckdb"];

type Kind =
  | "array"
  | "boolean"
  | "date"
  | "float"
  | "integer"
  | "numeric"
  | "text"
  | "timestamp";

const KIND_BY_TYPE: Record<string, Kind> = {
  bool: "boolean",
  bpchar: "text",
  date: "date",
  float4: "float",
  float8: "float",
  int2: "integer",
  int4: "integer",
  int8: "integer",
  json: "text",
  jsonb: "text",
  numeric: "numeric",
  text: "text",
  timestamp: "timestamp",
  timestamptz: "timestamp",
  uuid: "text",
  varchar: "text",
};

interface Column {
  name: string;
  kind: Kind;
}

export interface CapturedTable {
  schema: string;
  name: string;
  columns: Column[];
  primaryKey: string[];
}

export interface Comparison {
  table: string;
  counts: Record<"postgres" | Warehouse, number>;
  checksums: Record<"postgres" | Warehouse, string>;
  problems: string[];
  notes: string[];
}

export async function capturedTables(stack: Stack): Promise<CapturedTable[]> {
  const rows = await stack.sql(`
    select p.schemaname::text, p.tablename::text, a.attname::text, t.typname::text, t.typcategory::text,
      array_position(i.indkey::int2[], a.attnum)::text
    from pg_publication_tables p
    join pg_class c on c.oid = format('%I.%I', p.schemaname, p.tablename)::regclass
    join pg_attribute a on a.attrelid = c.oid and a.attname = any(p.attnames)
    join pg_type t on t.oid = a.atttypid
    left join pg_index i on i.indrelid = c.oid and i.indisprimary
    where p.pubname = '${stack.config.publicationName}'
    order by 1, 2, a.attnum`);
  const tables = new Map<string, CapturedTable & { keys: [number, string][] }>();
  for (const [schema, name, column, type, category, keyPosition] of rows) {
    if (!schema || !name || !column || !type) continue;
    const id = `${schema}.${name}`;
    const table = tables.get(id) ?? { schema, name, columns: [], primaryKey: [], keys: [] };
    tables.set(id, table);
    const kind =
      category === "A" ? "array" : category === "E" ? "text" : KIND_BY_TYPE[type];
    if (!kind) {
      throw new Error(`${id}.${column} has type ${type}, which the compare tool cannot normalise`);
    }
    table.columns.push({ name: column, kind });
    if (keyPosition) table.keys.push([Number(keyPosition), column]);
  }
  return [...tables.values()].map(({ keys, ...table }) => {
    if (keys.length === 0) throw new Error(`${table.name} has no primary key`);
    return {
      ...table,
      primaryKey: keys.sort(([a], [b]) => a - b).map(([, column]) => column),
    };
  });
}

function toText(engine: "postgres" | Warehouse, { name, kind }: Column): string {
  const column = engine === "clickhouse" ? `\`${name}\`` : `"${name}"`;
  if (engine === "postgres") {
    if (kind === "timestamp") return `(extract(epoch from ${column}) * 1000000)::bigint::text`;
    if (kind === "array") return `to_json(${column})::text`;
    return `${column}::text`;
  }
  if (engine === "clickhouse") {
    if (kind === "timestamp") return `toString(toUnixTimestamp64Micro(${column}))`;
    if (kind === "array") return `toJSONString(${column})`;
    return `toString(${column})`;
  }
  if (kind === "timestamp") return `cast(epoch_us(${column}) as varchar)`;
  if (kind === "array") return `cast(to_json(${column}) as varchar)`;
  return `cast(${column} as varchar)`;
}

function canonical(value: string | null, kind: Kind): string | null {
  if (value === null) return null;
  if (kind === "float") return String(Number(value));
  if (kind === "numeric" && value.includes(".")) return value.replace(/\.?0+$/, "");
  if (kind === "array") return JSON.stringify(JSON.parse(value));
  return value;
}

export async function compare(
  stack: Stack,
  lastFenceId: string | null,
): Promise<Comparison[]> {
  const tables = await capturedTables(stack);
  const relations = tables.map((table) => ({
    clickhouse: relation(stack, "clickhouse", table, lastFenceId),
    duckdb: relation(stack, "duckdb", table, lastFenceId),
    postgres: `"${table.schema}"."${table.name}"${fenceFilter(table, lastFenceId)}`,
  }));

  const read = {
    postgres: (queries: string[]) => attemptAll(queries, stack.sql),
    clickhouse: (queries: string[]) => attemptAll(queries, stack.clickhouse),
    duckdb: stack.duckdb,
  };
  const select = (engine: "postgres" | Warehouse, columns: Column[], from: string) =>
    `select ${columns.map((column) => toText(engine, column)).join(", ")} from ${from}`;

  const viewColumns = {
    clickhouse: await read.clickhouse(relations.map((r) => `describe (select * from ${r.clickhouse})`)),
    duckdb: await read.duckdb(relations.map((r) => `describe select * from ${r.duckdb}`)),
  };
  const available = (warehouse: Warehouse, index: number) => {
    const described = viewColumns[warehouse][index];
    if (!described || "error" in described) return null;
    return new Set(described.rows.map((row) => row[0]));
  };
  const comparable = (warehouse: Warehouse, index: number, table: CapturedTable) =>
    table.columns.filter(({ name }) => available(warehouse, index)?.has(name));

  const source = await read.postgres(
    tables.map((table, i) => select("postgres", table.columns, relations[i]!.postgres)),
  );
  const views = Object.fromEntries(
    await Promise.all(
      WAREHOUSES.map(async (warehouse) => [
        warehouse,
        await read[warehouse](
          tables.map((table, i) =>
            select(warehouse, comparable(warehouse, i, table), relations[i]![warehouse]),
          ),
        ),
      ]),
    ),
  ) as Record<Warehouse, Awaited<ReturnType<typeof stack.duckdb>>>;

  return tables.map((table, i) => {
    const result: Comparison = {
      table: `${table.schema}.${table.name}`,
      counts: { postgres: 0, clickhouse: 0, duckdb: 0 },
      checksums: { postgres: "", clickhouse: "", duckdb: "" },
      problems: [],
      notes: [],
    };
    const sourceRead = source[i]!;
    if ("error" in sourceRead) throw new Error(sourceRead.error);
    const expected = normalise(sourceRead.rows, table.columns);
    result.counts.postgres = expected.length;
    result.checksums.postgres = checksum(expected, table);

    for (const warehouse of WAREHOUSES) {
      const present = available(warehouse, i);
      const viewRead = views[warehouse][i]!;
      if (!present) {
        if (expected.length === 0 && table.schema === "cdc") continue;
        result.problems.push(`${warehouse}: the view or change log is missing`);
        continue;
      }
      const missing = table.columns.filter(({ name }) => !present.has(name));
      if ("error" in viewRead) {
        result.problems.push(`${warehouse}: ${viewRead.error.slice(0, 300)}`);
        continue;
      }
      result.counts[warehouse] = viewRead.rows.length;
      if (missing.length > 0) {
        if (viewRead.rows.length > 0 || expected.length > 0) {
          result.problems.push(
            `${warehouse}: missing columns ${missing.map(({ name }) => name).join(", ")}`,
          );
        } else {
          result.checksums[warehouse] = result.checksums.postgres;
        }
        continue;
      }
      const actual = normalise(viewRead.rows, table.columns);
      result.checksums[warehouse] = checksum(actual, table);
      const names = new Set(table.columns.map(({ name }) => name));
      const extra = [...present].filter((name) => name && !names.has(name) && !name.startsWith("__"));
      if (extra.length > 0) {
        result.notes.push(`${warehouse}: extra columns not in the source: ${extra.join(", ")}`);
      }
      const { problems, nullArrays } = differences(table, expected, actual, warehouse);
      result.problems.push(...problems.map((problem) => `${warehouse}: ${problem}`));
      if (nullArrays > 0) {
        result.notes.push(`clickhouse: ${nullArrays} null arrays read as []`);
      }
    }
    return result;
  });
}

function relation(
  stack: Stack,
  warehouse: Warehouse,
  table: CapturedTable,
  lastFenceId: string | null,
): string {
  if (table.schema === "public") return `${stack.schema}.stg_${table.name}`;
  const columns = table.columns.map(({ name }) => name).join(", ");
  return `(select distinct ${columns} from ${stack.changeLog(warehouse, `${table.schema}_${table.name}`)}${fenceFilter(table, lastFenceId)}) as log`;
}

// The wrapper writes more heartbeat rows after the fence, and a drain does not wait for them.
function fenceFilter(table: CapturedTable, lastFenceId: string | null): string {
  return table.schema === "cdc" && table.name === "heartbeat"
    ? ` where id <= ${lastFenceId ?? 0}`
    : "";
}

async function attemptAll(
  queries: string[],
  query: (text: string) => Promise<Row[]>,
): Promise<({ rows: Row[] } | { error: string })[]> {
  const results = [];
  for (const text of queries) {
    results.push(
      await query(text).then(
        (rows) => ({ rows }),
        (err: unknown) => ({ error: err instanceof Error ? err.message : String(err) }),
      ),
    );
  }
  return results;
}

function normalise(rows: Row[], columns: Column[]): Row[] {
  return rows.map((row) =>
    row.map((value, i) => canonical(value, columns[i]!.kind)),
  );
}

function keyOf(row: Row, table: CapturedTable): string {
  return table.primaryKey
    .map((name) => {
      const value = row[table.columns.findIndex((column) => column.name === name)];
      return `${name}=${value}`;
    })
    .join(" ");
}

function checksum(rows: Row[], table: CapturedTable): string {
  const hash = createHash("sha256");
  const lines = rows.map((row) =>
    JSON.stringify(
      row.map((value, i) => (table.columns[i]!.kind === "array" ? (value ?? "[]") : value)),
    ),
  );
  for (const line of lines.sort()) hash.update(line).update("\n");
  return hash.digest("hex").slice(0, 12);
}

function differences(
  table: CapturedTable,
  expected: Row[],
  actual: Row[],
  warehouse: Warehouse,
): { problems: string[]; nullArrays: number } {
  const actualByKey = new Map(actual.map((row) => [keyOf(row, table), row]));
  const expectedKeys = new Set<string>();
  const missing: string[] = [];
  const changed: string[] = [];
  let nullArrays = 0;

  for (const row of expected) {
    const key = keyOf(row, table);
    expectedKeys.add(key);
    const other = actualByKey.get(key);
    if (!other) {
      missing.push(key);
      continue;
    }
    const cells = table.columns.flatMap(({ name, kind }, i) => {
      const [left, right] = [row[i] ?? null, other[i] ?? null];
      if (left === right) return [];
      if (warehouse === "clickhouse" && kind === "array" && left === null && right === "[]") {
        nullArrays += 1;
        return [];
      }
      return [`${name} postgres=${shorten(left)} ${warehouse}=${shorten(right)}`];
    });
    if (cells.length > 0) changed.push(`${key}: ${cells.join("; ")}`);
  }
  const extra = [...actualByKey.keys()].filter((key) => !expectedKeys.has(key));
  const duplicates = actual.length - actualByKey.size;
  const problems = [
    ...describe("missing rows", missing),
    ...describe("extra rows", extra),
    ...describe("different rows", changed),
    ...(duplicates > 0 ? [`${duplicates} duplicate keys`] : []),
  ];
  return { problems, nullArrays };
}

function describe(label: string, items: string[]): string[] {
  if (items.length === 0) return [];
  const sample = items.slice(0, SAMPLE_SIZE).map((item) => `\n      ${item}`);
  return [`${items.length} ${label}, for example:${sample.join("")}`];
}

function shorten(value: string | null): string {
  if (value === null) return "null";
  return value.length > 60 ? `${JSON.stringify(value.slice(0, 60))}...` : JSON.stringify(value);
}

export function formatComparison(results: Comparison[]): string {
  const lines = results.map(({ table, counts, checksums, problems, notes }) => {
    const engines = (["postgres", "clickhouse", "duckdb"] as const).map(
      (engine) => `${counts[engine]}/${checksums[engine] || "-"}`.padEnd(21),
    );
    return [
      `  ${problems.length > 0 ? "DIFF" : "ok  "} ${table.padEnd(28)} ${engines.join(" ")}`,
      ...problems.map((problem) => `    ${problem}`),
      ...notes.map((note) => `    note: ${note}`),
    ].join("\n");
  });
  const header = ["postgres", "clickhouse", "duckdb"].map((name) => name.padEnd(21));
  return [`  rows/checksum${" ".repeat(20)} ${header.join(" ")}`, ...lines].join("\n");
}
