import { z } from "zod";
import type { CapturedTable, Fence } from "#cdc/state";

export interface SlotStatus {
  confirmedFlushLsn: string | null;
  walStatus: string | null;
  retainedWalBytes: number | null;
}

export interface SourceSession {
  writeFence(): Promise<Fence>;
  readSlot(): Promise<SlotStatus | null>;
  readPendingTables(): Promise<string[] | null>;
  readCapturedTables(): Promise<CapturedTable[]>;
  close(): Promise<void>;
}

const OBJECT_IN_USE = "55006";
const FENCE_TABLE = "cdc.heartbeat";

const CapturedColumnRow = z.object({
  schema_name: z.string(),
  table_name: z.string(),
  has_rows: z.enum(["true", "false"]),
  column_name: z.string(),
  transaction_id: z.string(),
});

type SourceRow = Record<string, string | null>;

interface SourceClient {
  query(sql: string, values?: string[]): Promise<{ rows: SourceRow[] }>;
  end(): Promise<void>;
}

// A pgoutput Relation message is "R", a four-byte OID, then the schema and
// table names, each ending in a zero byte.
function relationName(message: string): string {
  const [schema, table] = Buffer.from(message, "hex")
    .subarray(5)
    .toString()
    .split("\0");
  return `${schema}.${table}`;
}

export function createSourceSession(
  client: SourceClient,
  { slotName, publicationName }: { slotName: string; publicationName: string },
): SourceSession {
  return {
    async writeFence() {
      const inserted = await client.query(
        "INSERT INTO cdc.heartbeat DEFAULT VALUES RETURNING id::text AS id",
      );
      const position = await client.query(
        "SELECT pg_current_wal_lsn()::text AS lsn",
      );
      const id = inserted.rows[0]?.["id"];
      const lsn = position.rows[0]?.["lsn"];
      if (!id || !lsn) throw new Error("Fence insert returned no row");
      return { id, lsn };
    },
    async readSlot() {
      const { rows } = await client.query(
        `SELECT confirmed_flush_lsn::text AS confirmed_flush_lsn,
                wal_status,
                pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn)::text AS retained_bytes
           FROM pg_replication_slots
          WHERE slot_name = $1`,
        [slotName],
      );
      const row = rows[0];
      if (!row) return null;
      const retainedBytes = row["retained_bytes"];
      return {
        confirmedFlushLsn: row["confirmed_flush_lsn"] ?? null,
        walStatus: row["wal_status"] ?? null,
        retainedWalBytes:
          retainedBytes == null ? null : Number(retainedBytes),
      };
    },
    // Peeking leaves the slot where it is. It lists the published tables changed
    // after the position the slot confirmed, or null while the slot is in use.
    async readPendingTables() {
      try {
        const { rows } = await client.query(
          `SELECT encode(data, 'hex') AS message
             FROM pg_logical_slot_peek_binary_changes(
                    $1, NULL, 1000,
                    'proto_version', '1', 'publication_names', $2)
            WHERE get_byte(data, 0) = ascii('R')`,
          [slotName, publicationName],
        );
        const tables = rows.map((row) => relationName(row["message"]!));
        return [...new Set(tables)].filter((table) => table !== FENCE_TABLE);
      } catch (err) {
        if (err instanceof Error && "code" in err && err.code === OBJECT_IN_USE) {
          return null;
        }
        throw err;
      }
    },
    // The xmin of a pg_attribute row is the transaction that last altered the
    // column. Row counts are estimates, because counting would lock the tables.
    async readCapturedTables() {
      const { rows } = await client.query(
        `SELECT p.schemaname AS schema_name,
                p.tablename AS table_name,
                (greatest(c.reltuples, pg_stat_get_live_tuples(c.oid)) > 0)::text AS has_rows,
                a.attname AS column_name,
                a.xmin::text AS transaction_id
           FROM pg_publication_tables p
           JOIN pg_namespace n ON n.nspname = p.schemaname
           JOIN pg_class c ON c.relnamespace = n.oid AND c.relname = p.tablename
           JOIN pg_attribute a ON a.attrelid = c.oid
          WHERE p.pubname = $1
            AND a.attnum > 0
            AND NOT a.attisdropped
          ORDER BY p.schemaname, p.tablename, a.attnum`,
        [publicationName],
      );
      const tables = new Map<string, CapturedTable>();
      for (const row of z.array(CapturedColumnRow).parse(rows)) {
        const key = `${row.schema_name}.${row.table_name}`;
        const table = tables.get(key) ?? {
          schema: row.schema_name,
          name: row.table_name,
          hasRows: row.has_rows === "true",
          columns: [],
        };
        table.columns.push({
          name: row.column_name,
          transactionId: row.transaction_id,
        });
        tables.set(key, table);
      }
      if (tables.size === 0) {
        throw new Error(`Publication ${publicationName} has no tables`);
      }
      return [...tables.values()];
    },
    close: () => client.end(),
  };
}
