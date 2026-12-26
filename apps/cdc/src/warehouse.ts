import { createClickHouseClient } from "@maindeck/adapter-clickhouse/client";
import {
  createDuckDbClient,
  motherDuckConnection,
  type DuckDbConnection,
  type RunDuckDbQuery,
} from "@maindeck/adapter-motherduck/client";
import { z } from "zod";
import type {
  ClickHouseSettings,
  DuckDbSettings,
} from "#cdc/monitoring-config";

const TIMEOUT_MS = 60_000;

interface WarehouseFence {
  id: string;
  createdAt: Date;
}

export interface Warehouse {
  newestFence(): Promise<WarehouseFence | null>;
  listColumns(): Promise<Map<string, Set<string>>>;
  newestTransactionId(changeLog: string): Promise<string | null>;
}

const FenceRows = z.array(
  z.object({ id: z.string(), created_ms: z.coerce.number<string | number>() }),
);
const ColumnRows = z.array(
  z.object({ change_log: z.string(), column_name: z.string() }),
);
const TableRows = z.array(z.object({ change_log: z.string() }));
const TransactionRows = z.array(
  z.object({ transaction_id: z.string().nullable() }),
);

type Query = <T>(rows: z.ZodType<T>, sql: string) => Promise<T>;

function literal(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function identifier(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

function toColumnMap(
  rows: z.infer<typeof ColumnRows>,
): Map<string, Set<string>> {
  const columns = new Map<string, Set<string>>();
  for (const row of rows) {
    const names = columns.get(row.change_log) ?? new Set();
    columns.set(row.change_log, names.add(row.column_name));
  }
  return columns;
}

function createReader(
  query: Query,
  relation: (changeLog: string) => string,
  epochMs: string,
  text: string,
): Omit<Warehouse, "listColumns"> {
  return {
    async newestFence() {
      const [row] = await query(
        FenceRows,
        `SELECT CAST(id AS ${text}) AS id, ${epochMs}(created_at) AS created_ms
           FROM ${relation("cdc_heartbeat")} AS heartbeat
          WHERE __op <> 'd'
          ORDER BY heartbeat.id DESC
          LIMIT 1`,
      );
      return row
        ? { id: row.id, createdAt: new Date(row.created_ms) }
        : null;
    },
    async newestTransactionId(changeLog) {
      const [row] = await query(
        TransactionRows,
        `SELECT CAST(max(__source_txId) AS ${text}) AS transaction_id
           FROM ${relation(changeLog)}`,
      );
      return row?.transaction_id ?? null;
    },
  };
}

export function createClickHouseWarehouse(
  settings: ClickHouseSettings,
  namespace: string,
  fetchImpl: typeof fetch = fetch,
): Warehouse {
  const { query } = createClickHouseClient(settings, {
    settings: {
      // 1 would also forbid the setting that lists data lake tables.
      readonly: "2",
      show_data_lake_catalogs_in_system_tables: "1",
    },
    timeoutMs: TIMEOUT_MS,
    fetchImpl,
  });

  return {
    ...createReader(
      query,
      (changeLog) =>
        `${identifier(settings.lakeDatabase)}.${identifier(`${namespace}.${changeLog}`)}`,
      "toUnixTimestamp64Milli",
      "Nullable(String)",
    ),
    async listColumns() {
      const prefix = `${namespace}.`;
      const rows = await query(
        ColumnRows,
        `SELECT substring(table, ${prefix.length + 1}) AS change_log, name AS column_name
           FROM system.columns
          WHERE database = ${literal(settings.lakeDatabase)}
            AND startsWith(table, ${literal(prefix)})`,
      );
      return toColumnMap(rows);
    },
  };
}

export function createDuckDbWarehouse(
  settings: DuckDbSettings,
  namespace: string,
  run: RunDuckDbQuery,
): Warehouse {
  const { query } = createDuckDbClient(connectionFor(settings), {
    run,
    timeoutMs: TIMEOUT_MS,
  });
  const relation = (changeLog: string) =>
    [settings.lakeDatabase, namespace, changeLog].map(identifier).join(".");

  return {
    ...createReader(query, relation, "epoch_ms", "VARCHAR"),
    async listColumns() {
      const tables = await query(
        TableRows,
        `SELECT DISTINCT table_name AS change_log
           FROM system.information_schema.tables
          WHERE table_catalog = ${literal(settings.lakeDatabase)}
            AND table_schema = ${literal(namespace)}`,
      );
      if (tables.length === 0) return new Map();
      // information_schema.columns holds a placeholder until a table is loaded.
      const rows = await query(
        ColumnRows,
        tables
          .map(
            ({ change_log }) =>
              `SELECT ${literal(change_log)} AS change_log, column_name FROM (DESCRIBE ${relation(change_log)})`,
          )
          .join(" UNION ALL "),
      );
      return toColumnMap(rows);
    },
  };
}

function connectionFor(settings: DuckDbSettings): DuckDbConnection {
  if (settings.lake === "motherduck") {
    return motherDuckConnection(settings.token);
  }
  const alias = identifier(settings.lakeDatabase);
  const load = ["INSTALL httpfs", "LOAD httpfs", "INSTALL iceberg", "LOAD iceberg"];
  if (settings.lake === "basin") {
    return {
      database: ":memory:",
      config: {},
      setup: [
        ...load,
        `CREATE SECRET cdc_catalog (TYPE iceberg, TOKEN ${literal(settings.token)})`,
        `ATTACH ${literal(settings.warehouse)} AS ${alias} (TYPE iceberg, SECRET cdc_catalog, READ_ONLY, ENDPOINT ${literal(settings.catalogUri)})`,
      ],
      secret: settings.token,
    };
  }
  return {
    database: ":memory:",
    config: {},
    setup: [
      ...load,
      `CREATE SECRET cdc_storage (TYPE s3, KEY_ID ${literal(settings.s3KeyId)}, SECRET ${literal(settings.s3Secret)}, ENDPOINT 'localhost:9000', URL_STYLE 'path', USE_SSL false, REGION 'us-east-1')`,
      `ATTACH 's3://warehouse/' AS ${alias} (TYPE iceberg, READ_ONLY, ENDPOINT 'http://localhost:8181', AUTHORIZATION_TYPE 'none', ACCESS_DELEGATION_MODE 'none')`,
    ],
    secret: settings.s3Secret,
  };
}
