import type { R2Usage, R2UsageWindow } from "@maindeck/adapter-r2/usage";
import { describe, expect, it } from "vitest";
import { runExternalChecks } from "#cdc/external-checks";
import type { R2UsageSettings } from "#cdc/monitoring-config";
import { emptyState, type CapturedTable, type CdcState } from "#cdc/state";
import type { Warehouse } from "#cdc/warehouse";

type Checks = Parameters<typeof runExternalChecks>[0];

const now = new Date("2026-12-24T12:00:00Z");
const drained: CdcState = {
  ...emptyState,
  lastFence: { id: "64", lsn: "0/64" },
  lastCompletedDrain: {
    startedAt: "2026-12-24T11:30:00Z",
    endedAt: "2026-12-24T11:35:00Z",
  },
};

const card: CapturedTable = {
  schema: "public",
  name: "card",
  hasRows: true,
  columns: [
    { name: "id", transactionId: "700" },
    { name: "rarity", transactionId: "900" },
    { name: "search_tsv", transactionId: "700" },
  ],
};

function reader(overrides: Partial<Warehouse> = {}): Warehouse {
  return {
    newestFence: async () => ({
      id: "65",
      createdAt: new Date("2026-12-24T11:34:00Z"),
    }),
    listColumns: async () =>
      new Map([["public_card", new Set(["id", "rarity", "__op"])]]),
    newestTransactionId: async () => null,
    ...overrides,
  };
}

function check(overrides: Partial<Checks>) {
  return runExternalChecks({
    mode: "drain",
    state: drained,
    now,
    warehouses: [],
    excludedColumns: [/^public.card.search_tsv$/i],
    r2: null,
    readR2Usage: async () => {
      throw new Error("not expected");
    },
    ...overrides,
  });
}

const named = (name: string, warehouse: Warehouse) => ({
  name,
  warehouse: { configured: true as const, settings: warehouse },
});

describe("fence freshness", () => {
  const fence = async (
    newest: { id: string; createdAt: Date } | null,
    overrides: Partial<Checks> = {},
  ) => {
    const { alerts } = await check({
      warehouses: [
        named("ClickHouse", reader()),
        named("MotherDuck", reader({ newestFence: async () => newest })),
      ],
      ...overrides,
    });
    return alerts.map((alert) => alert.message);
  };

  it("names the warehouse that lacks the drained fence, with the gap in ids and time", async () => {
    const createdAt = new Date("2026-12-24T11:05:00Z");
    expect(await fence({ id: "64", createdAt })).toEqual([]);
    expect(await fence({ id: "9", createdAt })).toEqual([
      "MotherDuck is behind: newest fence 9, created 2026-12-24T11:05:00.000Z, is 55 ids behind fence 64, the last one drained, and 30 minutes older than the end of the last drain at 2026-12-24T11:35:00Z",
    ]);
    expect(await fence(null)).toEqual([
      expect.stringContaining("MotherDuck has no fence at all"),
    ]);
  });

  it("allows 15 minutes in daemon mode, where the last fence written may still be in flight", async () => {
    const at = (createdAt: string) =>
      fence(
        { id: "60", createdAt: new Date(createdAt) },
        {
          mode: "daemon",
          now: new Date("2026-12-24T11:49:00Z"),
        },
      );
    expect(await at("2026-12-24T11:34:00Z")).toEqual([]);
    expect(await at("2026-12-24T11:33:59Z")).toEqual([
      expect.stringMatching(
        /4 ids behind fence 64, the last one written, and 15 minutes old/,
      ),
    ]);
  });
});

describe("source columns", () => {
  const columns = async (
    table: CapturedTable,
    overrides: Partial<Warehouse> = {},
  ) => {
    const { notes, alerts } = await check({
      state: {
        ...drained,
        sourceSchema: { recordedAt: "2026-12-24T11:30:00Z", tables: [table] },
      },
      warehouses: [named("DuckDB", reader(overrides))],
    });
    return {
      ok: notes.some((note) => note.startsWith("OK: source columns")),
      pending: notes.filter((note) => note.startsWith("Pending")),
      alerts: alerts.map((alert) => alert.message),
    };
  };
  const withoutRarity = async () => new Map([["public_card", new Set(["id"])]]);

  it("ignores only the configured exclusions", async () => {
    expect(await columns(card)).toEqual({ ok: true, pending: [], alerts: [] });
  });

  it("alerts once a later transaction has arrived without the column", async () => {
    const at = (newest: string | null) =>
      columns(card, {
        listColumns: withoutRarity,
        newestTransactionId: async () => newest,
      });
    expect((await at("1000")).alerts).toEqual([
      "DuckDB is missing public.card columns rarity, although rows written after they were added have arrived",
    ]);
    for (const inconclusive of ["900", "899", null]) {
      const { alerts, pending } = await at(inconclusive);
      expect(alerts).toEqual([]);
      expect(pending).toEqual([expect.stringContaining("columns rarity")]);
    }
  });

  it("alerts on a missing change log only when the source table has rows", async () => {
    const listColumns = async () => new Map();
    expect((await columns(card, { listColumns })).alerts).toEqual([
      expect.stringContaining("no change log for public.card"),
    ]);
    const empty = await columns({ ...card, hasRows: false }, { listColumns });
    expect(empty.alerts).toEqual([]);
    expect(empty.pending).toHaveLength(1);
  });
});

describe("checks that could not run", () => {
  it("never reports OK for a warehouse that is unconfigured or unrecorded", async () => {
    const { notes, alerts } = await check({
      state: emptyState,
      warehouses: [
        {
          name: "ClickHouse",
          warehouse: { configured: false, reason: "no password" },
        },
        named("DuckDB", reader()),
      ],
    });
    expect(alerts).toEqual([]);
    expect(notes.map((note) => note.split(":")[0])).toEqual([
      "Not run",
      "Not run",
      "Not run",
      "Not run",
      "Not applicable",
    ]);
    expect(notes[0]).toContain("no password");
  });

  it("alerts for the failing warehouse and still checks the other", async () => {
    const down = async () => {
      throw new Error("ECONNREFUSED");
    };
    const { notes, alerts } = await check({
      warehouses: [
        named("ClickHouse", reader({ newestFence: down })),
        named("DuckDB", reader()),
      ],
    });
    expect(alerts).toEqual([
      {
        check: "fence",
        message:
          "Could not check fence freshness, read by ClickHouse: ECONNREFUSED",
      },
    ]);
    expect(notes).toContainEqual(
      expect.stringMatching(/^OK: fence freshness, read by DuckDB/),
    );
  });
});

describe("R2 usage", () => {
  const settings: R2UsageSettings = {
    accountId: "account",
    bucket: "lake",
    token: "secret",
    maxStorageBytes: 8e9,
    maxClassAOperations: 700_000,
  };
  const atLimit: R2Usage = {
    storageBytes: 8e9,
    storageSampledAt: "2026-12-24T11:00:00Z",
    classAOperations: 700_000,
    unclassifiedActions: [],
  };
  const r2 = (usage: Partial<R2Usage>) =>
    check({
      r2: { configured: true, settings },
      readR2Usage: async () => ({ ...atLimit, ...usage }),
    });

  it("alerts above each limit, not at it", async () => {
    const { notes, alerts } = await r2({});
    expect(alerts).toEqual([]);
    expect(notes).toEqual([
      expect.stringMatching(/^OK: .*8000000000 bytes.*700000 Class A/),
    ]);
    const over = await r2({
      storageBytes: 8e9 + 1,
      classAOperations: 700_001,
    });
    expect(over.alerts).toHaveLength(2);
    expect(over.notes[0]).toMatch(/^Checked/);
  });

  it("alerts on an operation whose billing class is unknown", async () => {
    const { alerts } = await r2({ unclassifiedActions: ["NewAction"] });
    expect(alerts[0]?.message).toContain("NewAction");
  });

  it("asks for 30 days, inside the API's 31-day limit", async () => {
    let window: R2UsageWindow | undefined;
    await check({
      r2: { configured: true, settings },
      readR2Usage: async (_settings, seen) => {
        window = seen;
        return atLimit;
      },
    });
    expect(window).toEqual({
      start: new Date(now.getTime() - 30 * 86_400_000),
      end: now,
    });
  });

  it("says why it did not run, and alerts when the API fails", async () => {
    const missing = await check({
      r2: { configured: false, reason: "no token" },
    });
    expect(missing.notes).toEqual([expect.stringMatching(/^Not run.*no token/)]);
    const failed = await check({ r2: { configured: true, settings } });
    expect(failed).toMatchObject({
      notes: [],
      alerts: [{ check: "r2-usage" }],
    });
  });
});
