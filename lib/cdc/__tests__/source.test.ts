import { describe, expect, it } from "vitest";
import { createSourceSession } from "#cdc/source";

function sessionReturning(...results: Record<string, string | null>[][]) {
  return createSourceSession(
    {
      query: async () => ({ rows: results.shift() ?? [] }),
      end: async () => {},
    },
    "maindeck_cdc_docker",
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
      "slot",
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

  it("fails when a fence insert returns nothing", async () => {
    await expect(sessionReturning([]).writeFence()).rejects.toThrow();
  });
});
