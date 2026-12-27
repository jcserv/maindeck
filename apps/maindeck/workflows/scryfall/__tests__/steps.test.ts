import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { revalidateTag } from "next/cache";
import { getWritable } from "workflow";
import { Prisma } from "@maindeck/db/generated/prisma/client";
import { prisma } from "@maindeck/db";
import { JP_COLLECTOR_QUERIES } from "@maindeck/lib/ingest/jp-collector-queries";
import type { ScryfallCard } from "@maindeck/client-scryfall/types";
import { fallbackSlug } from "@maindeck/lib/ingest/diff";
import { getBatchStorage } from "@maindeck/lib/staging/index";
import {
  getLastCheckpoint,
  writeCheckpoint,
} from "@/workflows/_shared/checkpoint";
import {
  acquireIngestLock,
  releaseIngestLock,
} from "@/workflows/_shared/ingest-lock";
import {
  cleanupStaging,
  commitScryfallCheckpoint,
  downloadAndStage,
  fetchBulkManifest,
  ingestCollectorPrintings,
  invalidateSearchCache,
  SCRYFALL_SOURCE,
  upsertBatch,
} from "../steps";

vi.mock("@maindeck/db", () => {
  const prismaMock: Record<string, unknown> = {
    card: {
      findMany: vi.fn(),
      createMany: vi.fn(),
      update: vi.fn(),
    },
    printing: {
      findMany: vi.fn(),
      createMany: vi.fn(),
      update: vi.fn(),
    },
    cardToken: {
      upsert: vi.fn(),
    },
    ingestCheckpoint: {
      findUnique: vi.fn(),
      upsert: vi.fn(),
    },
    ingestLock: {
      create: vi.fn(),
      updateMany: vi.fn(),
      deleteMany: vi.fn(),
    },
  };
  // Accept both forms: $transaction([promise, ...]) and
  // $transaction((tx) => Promise.all([tx.x.update(...), ...])). The callback
  // form is passed the mock itself as `tx` so nested calls hit the same spies.
  prismaMock["$transaction"] = vi
    .fn()
    .mockImplementation(async (arg: unknown) => {
      if (typeof arg === "function") {
        return (arg as (tx: unknown) => unknown)(prismaMock);
      }
      return Promise.all(arg as Iterable<unknown>);
    });
  // Bulk upsert path: called as a tagged template, returns affected row count.
  prismaMock["$executeRaw"] = vi.fn().mockResolvedValue(0);
  return { prisma: prismaMock };
});

vi.mock("@maindeck/lib/staging/index", () => ({
  getBatchStorage: vi.fn(),
}));

vi.mock("next/cache", () => ({
  revalidateTag: vi.fn(),
}));

vi.mock("workflow", async () => {
  const actual = await vi.importActual<typeof import("workflow")>("workflow");
  return {
    ...actual,
    getWritable: vi.fn(),
  };
});

type FakeStorage = {
  writeBatch: ReturnType<typeof vi.fn>;
  readBatch: ReturnType<typeof vi.fn>;
  cleanup: ReturnType<typeof vi.fn>;
};

function fakeStorage(): FakeStorage {
  return {
    writeBatch: vi.fn().mockResolvedValue(undefined),
    readBatch: vi.fn(),
    cleanup: vi.fn().mockResolvedValue(undefined),
  };
}

const mockedPrisma = vi.mocked(prisma, true);
const mockedGetStorage = vi.mocked(getBatchStorage);

let storage: FakeStorage;

beforeEach(() => {
  vi.clearAllMocks();
  // Default mocks: empty existing rows, no-op writes.
  mockedPrisma.card.findMany.mockResolvedValue([] as never);
  mockedPrisma.card.createMany.mockResolvedValue({ count: 0 } as never);
  mockedPrisma.card.update.mockResolvedValue({} as never);
  (mockedPrisma.$executeRaw as ReturnType<typeof vi.fn>).mockResolvedValue(0);
  mockedPrisma.printing.findMany.mockResolvedValue([] as never);
  mockedPrisma.printing.createMany.mockResolvedValue({ count: 0 } as never);
  mockedPrisma.printing.update.mockResolvedValue({} as never);
  mockedPrisma.cardToken.upsert.mockResolvedValue({} as never);
  mockedPrisma.ingestCheckpoint.findUnique.mockResolvedValue(null as never);
  mockedPrisma.ingestCheckpoint.upsert.mockResolvedValue({} as never);
  mockedPrisma.ingestLock.create.mockResolvedValue({} as never);
  mockedPrisma.ingestLock.updateMany.mockResolvedValue({ count: 0 } as never);
  mockedPrisma.ingestLock.deleteMany.mockResolvedValue({ count: 0 } as never);
  storage = fakeStorage();
  mockedGetStorage.mockReturnValue(storage as never);
  vi.mocked(getWritable).mockImplementation(() => {
    throw new Error("no workflow context");
  });
});

afterEach(() => {
  vi.useRealTimers();
});

function autoAdvanceTimers() {
  vi.useFakeTimers();
  vi.setTimerTickMode("nextTimerAsync");
}

function makeCard(overrides: { [K in keyof ScryfallCard]?: ScryfallCard[K] | undefined } = {}): ScryfallCard {
  return {
    id: "scry-1",
    lang: "en",
    layout: "normal",
    games: ["paper"],
    name: "Test Card",
    type_line: "Creature — Wizard",
    oracle_text: "Do a thing.",
    mana_cost: "{1}{U}",
    cmc: 2,
    colors: ["U"],
    color_identity: ["U"],
    keywords: ["Flying"],
    power: "1",
    toughness: "2",
    legalities: { standard: "legal" },
    reserved: false,
    game_changer: false,
    set: "tst",
    set_name: "Test Set",
    collector_number: "1",
    finishes: ["nonfoil"],
    image_uris: { normal: "https://img/x.png" },
    prices: {},
    ...overrides,
  } as ScryfallCard;
}

describe("fetchBulkManifest", () => {
  beforeEach(autoAdvanceTimers);

  it("returns default_cards entry and sends expected headers", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          data: [
            {
              type: "default_cards",
              jsonl_download_uri: "https://d.example/file.jsonl.gz",
              updated_at: "2026-01-01T00:00:00Z",
            },
            {
              type: "oracle_cards",
              jsonl_download_uri: "https://d.example/oracle.jsonl.gz",
              updated_at: "2026-01-01T00:00:00Z",
            },
          ],
        }),
        { status: 200 },
      ),
    );

    const out = await fetchBulkManifest();
    expect(out).toEqual({
      downloadUri: "https://d.example/file.jsonl.gz",
      updatedAt: "2026-01-01T00:00:00Z",
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      "https://api.scryfall.com/bulk-data",
      expect.objectContaining({
        headers: expect.objectContaining({
          "User-Agent": "maindeck/0.1",
          Accept: "application/json",
        }),
      }),
    );

    fetchSpy.mockRestore();
  });

  it("retries then throws after exhausting attempts on persistent 500", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("", { status: 500 }));
    await expect(fetchBulkManifest()).rejects.toThrow(/500/);
    expect(fetchSpy.mock.calls.length).toBeGreaterThan(1);
    fetchSpy.mockRestore();
  });

  it("throws on 4xx without retrying", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("", { status: 404 }));
    await expect(fetchBulkManifest()).rejects.toThrow(/404/);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    fetchSpy.mockRestore();
  });

  it("recovers when a 5xx is followed by a 200", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("", { status: 500 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [
              {
                type: "default_cards",
                jsonl_download_uri: "https://d.example/file.jsonl.gz",
                updated_at: "2026-01-01T00:00:00Z",
              },
            ],
          }),
          { status: 200 },
        ),
      );
    const out = await fetchBulkManifest();
    expect(out.downloadUri).toBe("https://d.example/file.jsonl.gz");
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    fetchSpy.mockRestore();
  });

  it("throws when default_cards entry is missing", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          data: [
            {
              type: "oracle_cards",
              jsonl_download_uri: "https://d.example/oracle.jsonl.gz",
              updated_at: "2026-01-01T00:00:00Z",
            },
          ],
        }),
        { status: 200 },
      ),
    );
    await expect(fetchBulkManifest()).rejects.toThrow(
      "default_cards entry missing",
    );
    fetchSpy.mockRestore();
  });
});

describe("downloadAndStage", () => {
  function streamCards(cards: unknown[]): Response {
    const jsonl = cards.map((c) => JSON.stringify(c)).join("\n") + "\n";
    return new Response(gzipSync(jsonl), { status: 200 });
  }

  it("batches 2001 paper cards into two writes (2000 + 1) and counts skipped", async () => {
    const cards: ScryfallCard[] = [];
    for (let i = 0; i < 2001; i++) {
      cards.push(makeCard({ id: `p-${i}`, name: `Paper ${i}` }));
    }
    for (let i = 0; i < 10; i++) {
      cards.push(
        makeCard({
          id: `np-${i}`,
          name: `NonPaper ${i}`,
          games: ["mtgo", "arena"],
        }),
      );
    }

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(streamCards(cards));

    const out = await downloadAndStage("https://d.example/file.jsonl.gz", "run-1");

    expect(out.totalBatches).toBe(2);
    expect(out.filterSkipped).toBe(10);
    expect(storage.writeBatch).toHaveBeenCalledTimes(2);

    const firstCall = storage.writeBatch.mock.calls[0]!;
    const secondCall = storage.writeBatch.mock.calls[1]!;
    expect(firstCall[0]).toBe("run-1");
    expect(firstCall[1]).toBe(0);
    expect(firstCall[2]).toHaveLength(2000);
    expect(secondCall[1]).toBe(1);
    expect(secondCall[2]).toHaveLength(1);

    fetchSpy.mockRestore();
  });

  it("counts unparseable rows as filterSkipped", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(streamCards([{ broken: true }]));

    const out = await downloadAndStage("https://d.example/file.jsonl.gz", "run-x");
    expect(out.totalBatches).toBe(0);
    expect(out.filterSkipped).toBe(1);
    expect(storage.writeBatch).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("exactly BATCH (2000) cards → one batch, no trailing partial write", async () => {
    const cards: ScryfallCard[] = [];
    for (let i = 0; i < 2000; i++) {
      cards.push(makeCard({ id: `p-${i}`, name: `Paper ${i}` }));
    }
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(streamCards(cards));

    const out = await downloadAndStage("https://d.example/file.jsonl.gz", "run-2");

    expect(out.totalBatches).toBe(1);
    expect(out.filterSkipped).toBe(0);
    expect(storage.writeBatch).toHaveBeenCalledTimes(1);
    expect(storage.writeBatch.mock.calls[0]![2]).toHaveLength(2000);

    fetchSpy.mockRestore();
  });

  it("rejects with the staging error when a batch write fails mid-stream", async () => {
    const cards: ScryfallCard[] = [];
    for (let i = 0; i < 4001; i++) {
      cards.push(makeCard({ id: `p-${i}`, name: `Paper ${i}` }));
    }
    storage.writeBatch
      .mockRejectedValueOnce(new Error("blob put failed"))
      .mockResolvedValue(undefined);
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(streamCards(cards));

    await expect(
      downloadAndStage("https://d.example/file.jsonl.gz", "run-fail"),
    ).rejects.toThrow("blob put failed");

    fetchSpy.mockRestore();
  });

  it("rejects with the staging error when the last batch write fails", async () => {
    storage.writeBatch.mockRejectedValueOnce(new Error("blob put failed"));
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(streamCards([makeCard()]));

    await expect(
      downloadAndStage("https://d.example/file.jsonl.gz", "run-fail-last"),
    ).rejects.toThrow("blob put failed");

    fetchSpy.mockRestore();
  });

  it("keeps at most 8 staging writes in flight and waits for the rest before returning", async () => {
    const cards: ScryfallCard[] = [];
    for (let i = 0; i < 18001; i++) {
      cards.push(makeCard({ id: `p-${i}`, name: `Paper ${i}` }));
    }
    const release: (() => void)[] = [];
    storage.writeBatch.mockImplementation(
      () => new Promise<void>((resolve) => release.push(resolve)),
    );
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(streamCards(cards));
    const idle = () => new Promise((resolve) => setTimeout(resolve, 100));

    let settled = false;
    const done = downloadAndStage("https://d.example/file.jsonl.gz", "run-cap").finally(
      () => {
        settled = true;
      },
    );

    await vi.waitFor(
      () => expect(storage.writeBatch).toHaveBeenCalledTimes(8),
      { timeout: 10_000 },
    );
    await idle();
    expect(storage.writeBatch).toHaveBeenCalledTimes(8);

    release[0]!();
    await vi.waitFor(() => expect(storage.writeBatch).toHaveBeenCalledTimes(9));
    release[1]!();
    await vi.waitFor(() => expect(storage.writeBatch).toHaveBeenCalledTimes(10));

    for (let i = 2; i < 9; i++) release[i]!();
    await idle();
    expect(settled).toBe(false);

    release[9]!();
    await expect(done).resolves.toEqual({ totalBatches: 10, filterSkipped: 0 });

    fetchSpy.mockRestore();
  }, 15_000);

  it("zero cards pass filter → no writeBatch, totalBatches 0", async () => {
    const cards: ScryfallCard[] = [
      makeCard({ games: ["mtgo"] }),
      makeCard({ games: ["arena"] }),
    ];
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(streamCards(cards));

    const out = await downloadAndStage("https://d.example/file.jsonl.gz", "run-3");
    expect(out.totalBatches).toBe(0);
    expect(out.filterSkipped).toBe(2);
    expect(storage.writeBatch).not.toHaveBeenCalled();

    fetchSpy.mockRestore();
  });

  it("throws on non-OK download response", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("", { status: 500 }));
    await expect(
      downloadAndStage("https://d.example/file.jsonl.gz", "run-4"),
    ).rejects.toThrow("bulk download: 500");
    fetchSpy.mockRestore();
  });

  it("throws when response has no body", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      body: null,
    } as unknown as Response);
    await expect(
      downloadAndStage("https://d.example/file.jsonl.gz", "run-5"),
    ).rejects.toThrow("bulk download: 200");
    fetchSpy.mockRestore();
  });
});

describe("upsertBatch", () => {
  it("inserts new card and new printing", async () => {
    const card = makeCard({ id: "s-1", name: "A" });
    storage.readBatch.mockResolvedValue([card]);
    mockedPrisma.card.findMany
      .mockResolvedValueOnce([] as never)
      .mockResolvedValueOnce([{ id: 1, name: "A" }] as never);
    mockedPrisma.card.createMany.mockResolvedValue({ count: 1 } as never);
    mockedPrisma.printing.createMany.mockResolvedValue({ count: 1 } as never);

    const stats = await upsertBatch("run", 0);

    expect(stats.cardsInserted).toBe(1);
    expect(stats.cardsUpdated).toBe(0);
    expect(stats.cardsUnchanged).toBe(0);
    expect(stats.printingsInserted).toBe(1);
    expect(stats.printingsUpdated).toBe(0);
    expect(stats.printingsUnchanged).toBe(0);
    expect(stats.printingsFailed).toBe(0);
    expect(stats.skipped).toBe(0);
    expect(mockedPrisma.printing.createMany).toHaveBeenCalled();
  });

  it("credits intended printing inserts (diff size) regardless of skipDuplicates", async () => {
    const a = makeCard({ id: "s-1", name: "A" });
    const b = makeCard({ id: "s-2", name: "B" });
    storage.readBatch.mockResolvedValue([a, b]);
    mockedPrisma.card.findMany
      .mockResolvedValueOnce([] as never)
      .mockResolvedValueOnce([
        { id: 1, name: "A" },
        { id: 2, name: "B" },
      ] as never);
    mockedPrisma.card.createMany.mockResolvedValue({ count: 2 } as never);
    // skipDuplicates may collapse one of the two rows on retry; stats now
    // reflect the diff size we *intended* to insert, so the count is stable
    // across attempts.
    mockedPrisma.printing.createMany.mockResolvedValue({ count: 1 } as never);

    const stats = await upsertBatch("run", 0);
    expect(stats.printingsInserted).toBe(2);
  });

  it("updates card via $executeRaw bulk upsert when existing version differs", async () => {
    const card = makeCard({ id: "s-1", name: "A" });
    storage.readBatch.mockResolvedValue([card]);
    mockedPrisma.card.findMany.mockResolvedValue([
      { id: 7, name: "A", version: "stale", nameSlug: "a" },
    ] as never);

    const stats = await upsertBatch("run", 0);

    expect(stats.cardsUpdated).toBe(1);
    expect(stats.cardsInserted).toBe(0);
    expect(
      (mockedPrisma.$executeRaw as ReturnType<typeof vi.fn>).mock.calls.length,
    ).toBeGreaterThanOrEqual(1);
    expect(mockedPrisma.card.update).not.toHaveBeenCalled();
    expect(mockedPrisma.card.createMany).not.toHaveBeenCalled();
  });

  it("leaves card unchanged when existing version matches", async () => {
    const card = makeCard({ id: "s-1", name: "A" });
    const { toCardCreate } = await import("@maindeck/lib/ingest/map");
    const version = toCardCreate(card).version;

    storage.readBatch.mockResolvedValue([card]);
    mockedPrisma.card.findMany.mockResolvedValue([
      { id: 7, name: "A", version, nameSlug: "a" },
    ] as never);
    mockedPrisma.printing.findMany.mockResolvedValue([
      {
        scryfallId: "s-1",
        version: (await import("@maindeck/lib/ingest/map")).toPrintingCreate(7, card)
          .version,
      },
    ] as never);

    const stats = await upsertBatch("run", 0);

    expect(stats.cardsUnchanged).toBe(1);
    expect(stats.cardsUpdated).toBe(0);
    expect(stats.printingsUnchanged).toBe(1);
    expect(mockedPrisma.card.update).not.toHaveBeenCalled();
  });

  it("dedupes two Scryfall rows with the same name into 1 card / 2 printings", async () => {
    const a = makeCard({ id: "s-1", name: "Dup" });
    const b = makeCard({
      id: "s-2",
      name: "Dup",
      set: "other",
      collector_number: "2",
    });
    storage.readBatch.mockResolvedValue([a, b]);
    mockedPrisma.card.findMany
      .mockResolvedValueOnce([] as never)
      .mockResolvedValueOnce([{ id: 1, name: "Dup" }] as never);
    mockedPrisma.card.createMany.mockResolvedValue({ count: 1 } as never);
    mockedPrisma.printing.createMany.mockResolvedValue({ count: 2 } as never);

    const stats = await upsertBatch("run", 0);

    expect(stats.cardsInserted).toBe(1);
    expect(stats.printingsInserted).toBe(2);
  });

  it("inserts a card whose name slugs to empty string with null nameSlug", async () => {
    // toNameSlug strips punctuation; a name like "____" produces "", which
    // toCardCreate normalizes to null so multiple such names don't collide
    // on the unique constraint.
    const card = makeCard({ id: "s-1", name: "____" });
    storage.readBatch.mockResolvedValue([card]);
    mockedPrisma.card.findMany
      .mockResolvedValueOnce([] as never)
      .mockResolvedValueOnce([{ id: 1, name: "____" }] as never);
    mockedPrisma.card.createMany.mockResolvedValue({ count: 1 } as never);
    mockedPrisma.printing.createMany.mockResolvedValue({ count: 1 } as never);

    const stats = await upsertBatch("run", 0);

    expect(stats.cardsInserted).toBe(1);
    expect(stats.printingsInserted).toBe(1);
    expect(mockedPrisma.card.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.arrayContaining([
          expect.objectContaining({ name: "____", nameSlug: null }),
        ]),
      }),
    );
  });

  it("moves an unplayable card off a slug before inserting the playable card", async () => {
    const incoming = makeCard({ id: "s-a", name: "Gather the Townsfolk" });
    storage.readBatch.mockResolvedValue([incoming]);
    mockedPrisma.card.findMany
      .mockResolvedValueOnce([
        {
          id: 99,
          name: "Gather, the Townsfolk",
          version: "v",
          nameSlug: "gather-the-townsfolk",
          legalities: { modern: "not_legal" },
        },
      ] as never)
      .mockResolvedValueOnce([{ id: 100, name: "Gather the Townsfolk" }] as never);
    mockedPrisma.card.createMany.mockResolvedValue({ count: 1 } as never);
    mockedPrisma.printing.createMany.mockResolvedValue({ count: 1 } as never);

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const stats = await upsertBatch("run", 0);
    warnSpy.mockRestore();

    expect(mockedPrisma.card.update).toHaveBeenCalledWith({
      where: { id: 99 },
      data: {
        nameSlug: fallbackSlug("gather-the-townsfolk", "Gather, the Townsfolk"),
      },
    });
    expect(vi.mocked(revalidateTag)).toHaveBeenCalledWith(
      "card:gather-the-townsfolk",
      "max",
    );
    expect(mockedPrisma.card.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [
          expect.objectContaining({
            name: "Gather the Townsfolk",
            nameSlug: "gather-the-townsfolk",
          }),
        ],
      }),
    );
    expect(
      mockedPrisma.card.update.mock.invocationCallOrder[0],
    ).toBeLessThan(mockedPrisma.card.createMany.mock.invocationCallOrder[0]!);
    expect(stats.cardsInserted).toBe(1);
    expect(stats.printingsInserted).toBe(1);
  });

  it("logs and counts unmappable printings via printingsFailed without failing the batch", async () => {
    const bad = makeCard({
      id: "s-bad",
      name: "Bad",
      image_uris: undefined,
      card_faces: undefined,
    });
    storage.readBatch.mockResolvedValue([bad]);
    mockedPrisma.card.findMany
      .mockResolvedValueOnce([] as never)
      .mockResolvedValueOnce([{ id: 1, name: "Bad" }] as never);
    mockedPrisma.card.createMany.mockResolvedValue({ count: 1 } as never);

    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const stats = await upsertBatch("run", 0);

    expect(stats.cardsInserted).toBe(1);
    expect(stats.printingsFailed).toBe(1);
    expect(stats.skipped).toBe(1);
    expect(stats.printingsInserted).toBe(0);
    expect(errSpy).toHaveBeenCalledWith(
      expect.stringContaining('"scryfallId":"s-bad"'),
    );
    expect(errSpy).toHaveBeenCalledWith(
      expect.stringContaining('"message":"could not map printing"'),
    );
    expect(mockedPrisma.printing.findMany).not.toHaveBeenCalled();
    expect(mockedPrisma.printing.createMany).not.toHaveBeenCalled();
    errSpy.mockRestore();
  });

  it("throws so the step retries when an inserted card is missing after createMany", async () => {
    const a = makeCard({ id: "s-a", name: "A" });
    const b = makeCard({ id: "s-b", name: "B" });
    storage.readBatch.mockResolvedValue([a, b]);
    // "B" lost a unique race (e.g. its slug) to a concurrent batch, so
    // skipDuplicates dropped it and only "A" hydrates back.
    mockedPrisma.card.findMany
      .mockResolvedValueOnce([] as never)
      .mockResolvedValueOnce([{ id: 1, name: "A" }] as never);
    mockedPrisma.card.createMany.mockResolvedValue({ count: 1 } as never);

    await expect(upsertBatch("run", 0)).rejects.toThrow(/unique conflict/);
    expect(mockedPrisma.printing.createMany).not.toHaveBeenCalled();
  });

  it("inserts cards in name order so concurrent batches lock rows in the same order", async () => {
    storage.readBatch.mockResolvedValue([
      makeCard({ id: "s-c", name: "Cee" }),
      makeCard({ id: "s-a", name: "Ay" }),
      makeCard({ id: "s-b", name: "Bee" }),
    ]);
    mockedPrisma.card.findMany
      .mockResolvedValueOnce([] as never)
      .mockResolvedValueOnce([
        { id: 1, name: "Ay" },
        { id: 2, name: "Bee" },
        { id: 3, name: "Cee" },
      ] as never);

    await upsertBatch("run", 0);

    const data = mockedPrisma.card.createMany.mock.calls[0]![0]!.data as {
      name: string;
    }[];
    expect(data.map((c) => c.name)).toEqual(["Ay", "Bee", "Cee"]);
  });

  it("upserts changed cards in name order", async () => {
    storage.readBatch.mockResolvedValue([
      makeCard({ id: "s-c", name: "Cee" }),
      makeCard({ id: "s-a", name: "Ay" }),
      makeCard({ id: "s-b", name: "Bee" }),
    ]);
    mockedPrisma.card.findMany.mockResolvedValue([
      { id: 3, name: "Cee", version: "stale", nameSlug: "cee" },
      { id: 1, name: "Ay", version: "stale", nameSlug: "ay" },
      { id: 2, name: "Bee", version: "stale", nameSlug: "bee" },
    ] as never);

    await upsertBatch("run", 0);

    const rows = mockedPrisma.$executeRaw.mock.calls[0]![1] as Prisma.Sql;
    expect(
      rows.values.filter((v) => v === "Ay" || v === "Bee" || v === "Cee"),
    ).toEqual(["Ay", "Bee", "Cee"]);
  });

  it("skips printings that fail to map (no image)", async () => {
    const ok = makeCard({ id: "s-1", name: "A" });
    const bad = makeCard({
      id: "s-2",
      name: "B",
      image_uris: undefined,
      card_faces: undefined,
    });
    storage.readBatch.mockResolvedValue([ok, bad]);
    mockedPrisma.card.findMany
      .mockResolvedValueOnce([] as never)
      .mockResolvedValueOnce([
        { id: 1, name: "A" },
        { id: 2, name: "B" },
      ] as never);
    mockedPrisma.card.createMany.mockResolvedValue({ count: 2 } as never);
    mockedPrisma.printing.createMany.mockResolvedValue({ count: 1 } as never);

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const stats = await upsertBatch("run", 0);

    expect(stats.cardsInserted).toBe(2);
    expect(stats.printingsInserted).toBe(1);
    expect(stats.printingsFailed).toBe(1);
    expect(stats.skipped).toBe(1);
    warnSpy.mockRestore();
  });

  it("empty batch returns zero stats and makes no Prisma calls", async () => {
    storage.readBatch.mockResolvedValue([]);

    const stats = await upsertBatch("run", 0);

    expect(stats).toEqual({
      cardsInserted: 0,
      cardsUpdated: 0,
      cardsUnchanged: 0,
      printingsInserted: 0,
      printingsUpdated: 0,
      printingsUnchanged: 0,
      printingsFailed: 0,
      skipped: 0,
    });
    expect(mockedPrisma.card.findMany).not.toHaveBeenCalled();
    expect(mockedPrisma.printing.findMany).not.toHaveBeenCalled();
  });

  it("mixed printings: inserted + updated + unchanged, with $transaction for updates", async () => {
    const { toPrintingCreate } = await import("@maindeck/lib/ingest/map");

    const c1 = makeCard({ id: "s-new", name: "NewCard" });
    const c2 = makeCard({ id: "s-upd", name: "UpdCard" });
    const c3 = makeCard({ id: "s-same", name: "SameCard" });

    storage.readBatch.mockResolvedValue([c1, c2, c3]);

    const { toCardCreate } = await import("@maindeck/lib/ingest/map");
    mockedPrisma.card.findMany.mockResolvedValue([
      {
        id: 1,
        name: "NewCard",
        version: toCardCreate(c1).version,
        nameSlug: "newcard",
      },
      {
        id: 2,
        name: "UpdCard",
        version: toCardCreate(c2).version,
        nameSlug: "updcard",
      },
      {
        id: 3,
        name: "SameCard",
        version: toCardCreate(c3).version,
        nameSlug: "samecard",
      },
    ] as never);

    mockedPrisma.printing.findMany.mockResolvedValue([
      { scryfallId: "s-upd", version: "stale" },
      {
        scryfallId: "s-same",
        version: toPrintingCreate(3, c3).version,
      },
    ] as never);
    mockedPrisma.printing.createMany.mockResolvedValue({ count: 1 } as never);

    const stats = await upsertBatch("run", 0);

    expect(stats.cardsUnchanged).toBe(3);
    expect(stats.printingsInserted).toBe(1);
    expect(stats.printingsUpdated).toBe(1);
    expect(stats.printingsUnchanged).toBe(1);
    // Printing update now uses a single bulk $executeRaw upsert, not per-row updates.
    expect(
      (mockedPrisma.$executeRaw as ReturnType<typeof vi.fn>).mock.calls.length,
    ).toBeGreaterThanOrEqual(1);
    expect(mockedPrisma.printing.update).not.toHaveBeenCalled();
    // No tokens in this batch → $transaction is never called.
    expect(mockedPrisma.$transaction).not.toHaveBeenCalled();
  });
});

describe("cleanupStaging", () => {
  it("calls storage.cleanup exactly once with the runId and totalBatches", async () => {
    await cleanupStaging("run-xyz", 5);
    expect(storage.cleanup).toHaveBeenCalledTimes(1);
    expect(storage.cleanup).toHaveBeenCalledWith("run-xyz", 5);
  });

  it("defaults totalBatches to 0 when omitted", async () => {
    await cleanupStaging("run-zero");
    expect(storage.cleanup).toHaveBeenCalledWith("run-zero", 0);
  });
});

describe("getLastCheckpoint", () => {
  it("returns the stored updatedAt when a row exists", async () => {
    mockedPrisma.ingestCheckpoint.findUnique.mockResolvedValue({
      updatedAt: "2026-01-01T00:00:00Z",
    } as never);

    const out = await getLastCheckpoint(SCRYFALL_SOURCE);

    expect(out).toBe("2026-01-01T00:00:00Z");
    expect(mockedPrisma.ingestCheckpoint.findUnique).toHaveBeenCalledWith({
      where: { source: SCRYFALL_SOURCE },
      select: { updatedAt: true },
    });
  });

  it("returns null when no row exists", async () => {
    mockedPrisma.ingestCheckpoint.findUnique.mockResolvedValue(null as never);
    const out = await getLastCheckpoint(SCRYFALL_SOURCE);
    expect(out).toBeNull();
  });
});

describe("writeCheckpoint", () => {
  it("upserts with matching create and update payloads", async () => {
    await writeCheckpoint(SCRYFALL_SOURCE, "2026-02-02T00:00:00Z");

    expect(mockedPrisma.ingestCheckpoint.upsert).toHaveBeenCalledTimes(1);
    expect(mockedPrisma.ingestCheckpoint.upsert).toHaveBeenCalledWith({
      where: { source: SCRYFALL_SOURCE },
      create: {
        source: SCRYFALL_SOURCE,
        updatedAt: "2026-02-02T00:00:00Z",
      },
      update: { updatedAt: "2026-02-02T00:00:00Z" },
    });
  });
});

describe("acquireIngestLock", () => {
  it("returns true when no lock row exists", async () => {
    mockedPrisma.ingestLock.create.mockResolvedValueOnce({} as never);

    const acquired = await acquireIngestLock(SCRYFALL_SOURCE, "run-1");

    expect(acquired).toBe(true);
    expect(mockedPrisma.ingestLock.create).toHaveBeenCalledWith({
      data: { source: SCRYFALL_SOURCE, workflowId: "run-1" },
    });
    expect(mockedPrisma.ingestLock.updateMany).not.toHaveBeenCalled();
  });

  it("returns false when an active lock is held by another run", async () => {
    mockedPrisma.ingestLock.create.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("unique violation", {
        code: "P2002",
        clientVersion: "test",
      }),
    );
    mockedPrisma.ingestLock.updateMany.mockResolvedValueOnce({
      count: 0,
    } as never);

    const acquired = await acquireIngestLock(SCRYFALL_SOURCE, "run-2");

    expect(acquired).toBe(false);
  });

  it("steals a stale lock", async () => {
    mockedPrisma.ingestLock.create.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("unique violation", {
        code: "P2002",
        clientVersion: "test",
      }),
    );
    mockedPrisma.ingestLock.updateMany.mockResolvedValueOnce({
      count: 1,
    } as never);

    const acquired = await acquireIngestLock(SCRYFALL_SOURCE, "run-3");

    expect(acquired).toBe(true);
    const args = mockedPrisma.ingestLock.updateMany.mock.calls[0]![0] as {
      where: { source: string; acquiredAt: { lt: Date } };
      data: { workflowId: string };
    };
    expect(args.where.source).toBe(SCRYFALL_SOURCE);
    expect(args.where.acquiredAt.lt).toBeInstanceOf(Date);
    expect(args.data.workflowId).toBe("run-3");
  });

  it("rethrows non-P2002 Prisma errors from the lock create", async () => {
    const connectionErr = new Prisma.PrismaClientKnownRequestError(
      "connection failed",
      { code: "P1001", clientVersion: "test" },
    );
    mockedPrisma.ingestLock.create.mockRejectedValueOnce(connectionErr);

    await expect(
      acquireIngestLock(SCRYFALL_SOURCE, "run-err"),
    ).rejects.toThrow(connectionErr);
    expect(mockedPrisma.ingestLock.updateMany).not.toHaveBeenCalled();
  });

  it("rethrows plain (non-Prisma) errors from the lock create", async () => {
    const dbErr = new Error("unexpected DB error");
    mockedPrisma.ingestLock.create.mockRejectedValueOnce(dbErr);

    await expect(
      acquireIngestLock(SCRYFALL_SOURCE, "run-plain"),
    ).rejects.toThrow(dbErr);
    expect(mockedPrisma.ingestLock.updateMany).not.toHaveBeenCalled();
  });
});

describe("releaseIngestLock", () => {
  it("deletes only the lock row owned by the caller", async () => {
    await releaseIngestLock(SCRYFALL_SOURCE, "run-1");

    expect(mockedPrisma.ingestLock.deleteMany).toHaveBeenCalledWith({
      where: { source: SCRYFALL_SOURCE, workflowId: "run-1" },
    });
  });
});

describe("upsertBatch — token enrichment", () => {
  it("bulk upserts CardToken rows via $executeRaw for all_parts entries with component=token", async () => {
    const card = makeCard({
      id: "s-1",
      name: "Goblin Rabblemaster",
      all_parts: [
        {
          id: "token-goblin",
          component: "token",
          name: "Goblin Token",
          type_line: "Token Creature — Goblin",
          uri: "https://api.scryfall.com/cards/token-goblin",
        },
      ],
    });
    storage.readBatch.mockResolvedValue([card]);
    mockedPrisma.card.findMany
      .mockResolvedValueOnce([] as never)
      .mockResolvedValueOnce([
        { id: 1, name: "Goblin Rabblemaster" },
      ] as never);
    mockedPrisma.card.createMany.mockResolvedValue({ count: 1 } as never);
    mockedPrisma.printing.createMany.mockResolvedValue({ count: 1 } as never);

    const executeRawCallsBefore = mockedPrisma.$executeRaw.mock.calls.length;
    await upsertBatch("run", 0);

    // Token bulk upsert now uses $executeRaw, not $transaction + cardToken.upsert.
    expect(mockedPrisma.$executeRaw.mock.calls.length).toBeGreaterThan(
      executeRawCallsBefore,
    );
    expect(mockedPrisma.cardToken.upsert).not.toHaveBeenCalled();
    // Guard the table name: the CardToken model is @@map'd to `card_tokens`
    // (plural). A singular `card_token` target throws 42P01 in prod.
    const tokenCall = mockedPrisma.$executeRaw.mock.calls.at(-1)!;
    const sql = (tokenCall[0] as readonly string[]).join("");
    expect(sql).toContain("INSERT INTO card_tokens");
    expect(sql).not.toMatch(/INSERT INTO card_token\b/);
  });

  it("orders token rows by card id, then token id", async () => {
    const token = (id: string, name: string) => ({
      id,
      component: "token" as const,
      name,
      type_line: "Token Creature",
      uri: `https://api.scryfall.com/cards/${id}`,
    });
    storage.readBatch.mockResolvedValue([
      makeCard({
        id: "s-2",
        name: "Second",
        all_parts: [token("token-c", "C Token")],
      }),
      makeCard({
        id: "s-1",
        name: "First",
        all_parts: [token("token-b", "B Token"), token("token-a", "A Token")],
      }),
    ]);
    mockedPrisma.card.findMany
      .mockResolvedValueOnce([] as never)
      .mockResolvedValueOnce([
        { id: 1, name: "First" },
        { id: 2, name: "Second" },
      ] as never);

    await upsertBatch("run", 0);

    const rows = mockedPrisma.$executeRaw.mock.calls.at(-1)![1] as Prisma.Sql;
    expect(rows.values).toEqual([
      1, "A Token", "token-a",
      1, "B Token", "token-b",
      2, "C Token", "token-c",
    ]);
  });

  it("does not create CardToken rows for meld_part, meld_result, or combo_piece parts", async () => {
    const card = makeCard({
      id: "s-1",
      name: "Urza, Lord High Artificer",
      all_parts: [
        {
          id: "meld-part",
          component: "meld_part",
          name: "Meld Part",
          type_line: "Creature",
          uri: "https://api.scryfall.com/cards/meld-part",
        },
        {
          id: "meld-result",
          component: "meld_result",
          name: "Meld Result",
          type_line: "Creature",
          uri: "https://api.scryfall.com/cards/meld-result",
        },
        {
          id: "combo",
          component: "combo_piece",
          name: "Combo Piece",
          type_line: "Artifact",
          uri: "https://api.scryfall.com/cards/combo",
        },
      ],
    });
    storage.readBatch.mockResolvedValue([card]);
    mockedPrisma.card.findMany
      .mockResolvedValueOnce([] as never)
      .mockResolvedValueOnce([
        { id: 1, name: "Urza, Lord High Artificer" },
      ] as never);
    mockedPrisma.card.createMany.mockResolvedValue({ count: 1 } as never);
    mockedPrisma.printing.createMany.mockResolvedValue({ count: 1 } as never);

    const executeRawCallsBefore = mockedPrisma.$executeRaw.mock.calls.length;
    await upsertBatch("run", 0);

    // No token rows → $executeRaw should not have gained a new call.
    expect(mockedPrisma.$executeRaw.mock.calls.length).toBe(executeRawCallsBefore);
    expect(mockedPrisma.cardToken.upsert).not.toHaveBeenCalled();
  });

  it("does not create CardToken rows for a card with no all_parts", async () => {
    const card = makeCard({ id: "s-1", name: "Island" });
    storage.readBatch.mockResolvedValue([card]);
    mockedPrisma.card.findMany
      .mockResolvedValueOnce([] as never)
      .mockResolvedValueOnce([{ id: 1, name: "Island" }] as never);
    mockedPrisma.card.createMany.mockResolvedValue({ count: 1 } as never);
    mockedPrisma.printing.createMany.mockResolvedValue({ count: 1 } as never);

    const executeRawCallsBefore = mockedPrisma.$executeRaw.mock.calls.length;
    await upsertBatch("run", 0);

    expect(mockedPrisma.$executeRaw.mock.calls.length).toBe(executeRawCallsBefore);
    expect(mockedPrisma.cardToken.upsert).not.toHaveBeenCalled();
  });
});

describe("ingestCollectorPrintings", () => {
  beforeEach(autoAdvanceTimers);

  function searchResponse(
    cards: ScryfallCard[],
    opts: { has_more?: boolean; next_page?: string } = {},
  ): Response {
    return new Response(
      JSON.stringify({
        object: "list",
        data: cards,
        has_more: opts.has_more ?? false,
        next_page: opts.next_page,
      }),
      { status: 200 },
    );
  }

  it("happy path: upserts JP printings linked to existing English Cards", async () => {
    const jp1 = makeCard({
      id: "jp-1",
      name: "Counterspell",
      lang: "ja",
      printed_name: "対抗呪文",
      set: "sta",
      collector_number: "100",
    });
    const jp2 = makeCard({
      id: "jp-2",
      name: "Lightning Bolt",
      lang: "ja",
      printed_name: "稲妻",
      set: "neo",
      collector_number: "200",
    });
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(searchResponse([jp1]))
      .mockResolvedValueOnce(searchResponse([jp2]));
    mockedPrisma.card.findMany.mockResolvedValue([
      { id: 1, name: "Counterspell" },
      { id: 2, name: "Lightning Bolt" },
    ] as never);
    mockedPrisma.printing.findMany.mockResolvedValue([] as never);
    mockedPrisma.printing.createMany.mockResolvedValue({ count: 2 } as never);

    const stats = await ingestCollectorPrintings();

    expect(stats.printingsInserted).toBe(2);
    expect(mockedPrisma.printing.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.arrayContaining([
          expect.objectContaining({ lang: "ja", printedName: "対抗呪文" }),
        ]),
      }),
    );
    // One fetch per query (no pagination), every curated query issued.
    expect(fetchSpy).toHaveBeenCalledTimes(JP_COLLECTOR_QUERIES.length);
    fetchSpy.mockRestore();
  });

  it("UPDATE path: stale stored version routes the printing to a $executeRaw upsert carrying lang/printed_name and a version guard", async () => {
    const jp1 = makeCard({
      id: "jp-1",
      name: "Counterspell",
      lang: "ja",
      printed_name: "対抗呪文",
      set: "sta",
      collector_number: "100",
    });
    // Fresh Response per call: the body is single-use and every curated query
    // issues its own fetch.
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => searchResponse([jp1]));
    mockedPrisma.card.findMany.mockResolvedValue([
      { id: 1, name: "Counterspell" },
    ] as never);
    // Stored row carries a stale version for the fetched scryfallId, so
    // diffPrintings routes it to `toUpdate` rather than `toInsert`.
    mockedPrisma.printing.findMany.mockResolvedValue([
      { scryfallId: "jp-1", version: "stale" },
    ] as never);
    mockedPrisma.$executeRaw.mockResolvedValue(1 as never);

    const stats = await ingestCollectorPrintings();

    expect(stats.printingsUpdated).toBe(1);
    expect(mockedPrisma.printing.createMany).not.toHaveBeenCalled();
    expect(mockedPrisma.$executeRaw).toHaveBeenCalled();
    // Guard the UPDATE SQL: it must INSERT ... ON CONFLICT carrying the new
    // lang/printed_name columns and skip no-op rewrites via the version guard.
    const updateCall = mockedPrisma.$executeRaw.mock.calls.at(-1)!;
    const sql = (updateCall[0] as readonly string[]).join("");
    expect(sql).toContain("INSERT INTO printing");
    expect(sql).toContain("lang");
    expect(sql).toContain("printed_name");
    expect(sql).toContain("WHERE printing.version IS DISTINCT FROM");
    fetchSpy.mockRestore();
  });

  it("follows next_page to collect every printing across pages", async () => {
    const jp1 = makeCard({ id: "jp-1", name: "A", lang: "ja" });
    const jp2 = makeCard({ id: "jp-2", name: "B", lang: "ja" });
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      // query 1, page 1 → has_more
      .mockResolvedValueOnce(
        searchResponse([jp1], {
          has_more: true,
          next_page: "https://api.scryfall.com/cards/search?page=2",
        }),
      )
      // query 1, page 2
      .mockResolvedValueOnce(searchResponse([jp2]))
      // query 2, empty
      .mockResolvedValueOnce(searchResponse([]));
    mockedPrisma.card.findMany.mockResolvedValue([
      { id: 1, name: "A" },
      { id: 2, name: "B" },
    ] as never);
    mockedPrisma.printing.findMany.mockResolvedValue([] as never);
    mockedPrisma.printing.createMany.mockResolvedValue({ count: 2 } as never);

    const stats = await ingestCollectorPrintings();

    expect(stats.printingsInserted).toBe(2);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    fetchSpy.mockRestore();
  });

  it("skips printings whose name has no matching Card", async () => {
    const jp1 = makeCard({ id: "jp-1", name: "Unknown Card", lang: "ja" });
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(searchResponse([jp1]))
      .mockResolvedValueOnce(searchResponse([]));
    mockedPrisma.card.findMany.mockResolvedValue([] as never);

    const stats = await ingestCollectorPrintings();

    expect(stats.printingsInserted).toBe(0);
    expect(mockedPrisma.printing.createMany).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("treats a 404 (no cards matched) as an empty result, not an error", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({ object: "error", code: "not_found" }),
        { status: 404 },
      ),
    );

    const stats = await ingestCollectorPrintings();

    expect(stats.printingsInserted).toBe(0);
    // No cards collected → never reaches the Card lookup.
    expect(mockedPrisma.card.findMany).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("treats a missing `data` field on a 200 response as an empty page", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(
      async () =>
        new Response(JSON.stringify({ object: "list", has_more: false }), {
          status: 200,
        }),
    );

    const stats = await ingestCollectorPrintings();

    expect(stats.printingsInserted).toBe(0);
    expect(mockedPrisma.card.findMany).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("throws when the search API returns a non-404 error status", async () => {
    // 400 isn't in fetchWithRetry's default 5xx retry range, so it comes back
    // immediately as a non-ok Response and must route through throwForStatus
    // rather than the 404 "empty result" branch.
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({ object: "error", code: "bad_request" }),
        { status: 400 },
      ),
    );

    await expect(ingestCollectorPrintings()).rejects.toThrow(/400/);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    fetchSpy.mockRestore();
  });

  it("excludes results that parse but fail the paper-playable guard", async () => {
    const playable = makeCard({
      id: "jp-1",
      name: "Counterspell",
      lang: "ja",
      printed_name: "対抗呪文",
      set: "sta",
      collector_number: "100",
    });
    // Parses fine (valid shape), but isPaperPlayable rejects it: games has no
    // "paper" entry, mirroring a digital-only printing that snuck into a
    // curated JP query.
    const digitalOnly = makeCard({
      id: "jp-2",
      name: "Lightning Bolt",
      lang: "ja",
      games: ["arena"],
    });
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(searchResponse([playable, digitalOnly]))
      .mockResolvedValueOnce(searchResponse([]));
    mockedPrisma.card.findMany.mockResolvedValue([
      { id: 1, name: "Counterspell" },
    ] as never);
    mockedPrisma.printing.findMany.mockResolvedValue([] as never);
    mockedPrisma.printing.createMany.mockResolvedValue({ count: 1 } as never);

    const stats = await ingestCollectorPrintings();

    expect(stats.printingsInserted).toBe(1);
    // Only the paper-playable card's name is ever looked up — the
    // digital-only card was dropped before leaving fetchScryfallSearch.
    expect(mockedPrisma.card.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { name: { in: ["Counterspell"] } } }),
    );
    fetchSpy.mockRestore();
  });
});

describe("invalidateSearchCache", () => {
  it("revalidates the card-search tag exactly once", async () => {
    await invalidateSearchCache();
    expect(vi.mocked(revalidateTag)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(revalidateTag)).toHaveBeenCalledWith("card-search", "max");
  });
});

describe("throwForStatus 429 / parseRetryAfter (via downloadAndStage)", () => {
  it("classifies 429 with integer Retry-After (seconds) as RetryableError", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("", { status: 429, headers: { "retry-after": "30" } }),
    );
    await expect(
      downloadAndStage("https://d.example/file.jsonl.gz", "run-429a"),
    ).rejects.toThrow(/429 rate limited/);
    fetchSpy.mockRestore();
  });

  it("classifies 429 with HTTP-date Retry-After as RetryableError", async () => {
    const future = new Date(Date.now() + 60_000).toUTCString();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("", { status: 429, headers: { "retry-after": future } }),
    );
    await expect(
      downloadAndStage("https://d.example/file.jsonl.gz", "run-429b"),
    ).rejects.toThrow(/429 rate limited/);
    fetchSpy.mockRestore();
  });

  it("classifies 429 with no Retry-After header as RetryableError", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("", { status: 429 }));
    await expect(
      downloadAndStage("https://d.example/file.jsonl.gz", "run-429c"),
    ).rejects.toThrow(/429 rate limited/);
    fetchSpy.mockRestore();
  });

  it("classifies 429 with unparseable Retry-After as RetryableError", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("", { status: 429, headers: { "retry-after": "not-a-date" } }),
    );
    await expect(
      downloadAndStage("https://d.example/file.jsonl.gz", "run-429d"),
    ).rejects.toThrow(/429 rate limited/);
    fetchSpy.mockRestore();
  });
});

describe("commitScryfallCheckpoint", () => {
  it("upserts the checkpoint row and revalidates the card-search tag", async () => {
    await commitScryfallCheckpoint(SCRYFALL_SOURCE, "2026-04-01T00:00:00Z");

    expect(mockedPrisma.ingestCheckpoint.upsert).toHaveBeenCalledWith({
      where: { source: SCRYFALL_SOURCE },
      create: {
        source: SCRYFALL_SOURCE,
        updatedAt: "2026-04-01T00:00:00Z",
      },
      update: { updatedAt: "2026-04-01T00:00:00Z" },
    });
    expect(vi.mocked(revalidateTag)).toHaveBeenCalledWith("card-search", "max");
  });
});

describe("emitProgress (live workflow context)", () => {
  it("writes the progress entry through the namespaced writable when getWritable succeeds", async () => {
    const write = vi.fn().mockResolvedValue(undefined);
    const releaseLock = vi.fn();
    vi.mocked(getWritable).mockReturnValue({
      getWriter: () => ({ write, releaseLock }),
    } as never);

    storage.readBatch.mockResolvedValue([]);
    await upsertBatch("run-progress", 4, 9);

    expect(write).toHaveBeenCalledTimes(1);
    const entry = write.mock.calls[0]?.[0] as {
      batchIndex: number;
      totalBatches: number;
      ts: string;
    };
    expect(entry.batchIndex).toBe(4);
    expect(entry.totalBatches).toBe(9);
    expect(typeof entry.ts).toBe("string");
    expect(releaseLock).toHaveBeenCalledTimes(1);
  });

  it("releases the writer lock even if write throws", async () => {
    const write = vi.fn().mockRejectedValue(new Error("stream broken"));
    const releaseLock = vi.fn();
    vi.mocked(getWritable).mockReturnValue({
      getWriter: () => ({ write, releaseLock }),
    } as never);

    storage.readBatch.mockResolvedValue([]);

    await expect(upsertBatch("run-progress", 0)).rejects.toThrow(
      "stream broken",
    );
    expect(releaseLock).toHaveBeenCalledTimes(1);
  });
});
