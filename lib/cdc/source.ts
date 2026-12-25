import type { Fence } from "#cdc/state";

export interface SlotStatus {
  confirmedFlushLsn: string | null;
  walStatus: string | null;
  retainedWalBytes: number | null;
}

export interface SourceSession {
  writeFence(): Promise<Fence>;
  readSlot(): Promise<SlotStatus | null>;
  close(): Promise<void>;
}

type SourceRow = Record<string, string | null>;

interface SourceClient {
  query(sql: string, values?: string[]): Promise<{ rows: SourceRow[] }>;
  end(): Promise<void>;
}

export function createSourceSession(
  client: SourceClient,
  slotName: string,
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
    close: () => client.end(),
  };
}
