import { describe, expect, it } from "vitest";
import { createSourceSession } from "#cdc/source";

function sessionReturning(...results: Record<string, string | null>[][]) {
  return createSourceSession(
    {
      query: async () => ({ rows: results.shift() ?? [] }),
      end: async () => {},
    },
    { slotName: "maindeck_cdc_docker", publicationName: "maindeck_cdc_docker" },
  );
}

describe("createSourceSession", () => {
  it("reads the WAL position only after the fence row is committed", async () => {
    const statements: string[] = [];
    let ended = false;
    const session = createSourceSession(
      {
        query: async (sql) => {
          statements.push(sql);
          const row: Record<string, string> =
            statements.length === 1 ? { id: "7" } : { lsn: "0/20" };
          return { rows: [row] };
        },
        end: async () => {
          ended = true;
        },
      },
      { slotName: "slot", publicationName: "publication" },
    );
    expect(await session.writeFence()).toEqual({ id: "7", lsn: "0/20" });
    await session.close();
    expect(ended).toBe(true);
    expect(statements).toHaveLength(2);
    expect(statements[0]).toMatch(/INSERT INTO cdc\.heartbeat/);
  });

  it("distinguishes a missing slot from a slot with no positions yet", async () => {
    expect(await sessionReturning([]).readSlot()).toBeNull();
    expect(
      await sessionReturning([
        { confirmed_flush_lsn: null, wal_status: null, retained_bytes: null },
      ]).readSlot(),
    ).toEqual({
      confirmedFlushLsn: null,
      walStatus: null,
      retainedWalBytes: null,
    });
  });

  it("converts the retained size, which Postgres returns as text", async () => {
    const slot = await sessionReturning([
      {
        confirmed_flush_lsn: "0/10",
        wal_status: "reserved",
        retained_bytes: "3000000000",
      },
    ]).readSlot();
    expect(slot?.retainedWalBytes).toBe(3_000_000_000);
  });

  describe("readPendingTables", () => {
    const relation = (schema: string, table: string) => ({
      message: Buffer.concat([
        Buffer.from("R"),
        Buffer.from([0, 0, 0x40, 0]),
        Buffer.from(`${schema}\0${table}\0f\0\x01`),
      ]).toString("hex"),
    });
    const failing = (error: Error) =>
      createSourceSession(
        {
          query: async () => {
            throw error;
          },
          end: async () => {},
        },
        { slotName: "slot", publicationName: "publication" },
      );

    it("names changed tables once and ignores the wrapper's own fence rows", async () => {
      expect(
        await sessionReturning([relation("cdc", "heartbeat")]).readPendingTables(),
      ).toEqual([]);
      expect(
        await sessionReturning([
          relation("cdc", "heartbeat"),
          relation("public", "card"),
          relation("cdc", "table_event"),
          relation("public", "card"),
        ]).readPendingTables(),
      ).toEqual(["public.card", "cdc.table_event"]);
    });

    it("reports a slot that Debezium's connection still holds, but no other error", async () => {
      const busy = Object.assign(new Error("slot is active"), { code: "55006" });
      expect(await failing(busy).readPendingTables()).toBeNull();
      const denied = Object.assign(new Error("denied"), { code: "42501" });
      await expect(failing(denied).readPendingTables()).rejects.toThrow("denied");
    });
  });

  it("groups captured columns by table and rejects an empty publication", async () => {
    const column = (table: string, name: string, hasRows: string) => ({
      schema_name: "public",
      table_name: table,
      has_rows: hasRows,
      column_name: name,
      transaction_id: "700",
    });
    expect(
      await sessionReturning([
        column("card", "id", "true"),
        column("card", "name", "true"),
        column("deck", "id", "false"),
      ]).readCapturedTables(),
    ).toEqual([
      {
        schema: "public",
        name: "card",
        hasRows: true,
        columns: [
          { name: "id", transactionId: "700" },
          { name: "name", transactionId: "700" },
        ],
      },
      {
        schema: "public",
        name: "deck",
        hasRows: false,
        columns: [{ name: "id", transactionId: "700" }],
      },
    ]);
    await expect(sessionReturning([]).readCapturedTables()).rejects.toThrow(
      /no tables/,
    );
  });

  it("fails when a fence insert returns nothing", async () => {
    await expect(sessionReturning([]).writeFence()).rejects.toThrow();
  });
});
