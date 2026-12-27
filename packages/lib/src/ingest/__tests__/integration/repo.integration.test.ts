import { prisma } from "@maindeck/db";
import { Prisma } from "@maindeck/db/generated/prisma/client";
import {
  seedCard,
  seedPrinting,
} from "@maindeck/lib/__tests__/integration/fixtures";
import { describe, expect, it } from "vitest";
import type { CardCreateData, PrintingCreateData } from "../../map";
import {
  createIngestLock,
  findCheckpointRanAt,
  insertCards,
  resolveDeckFailures,
  stealStaleIngestLock,
  upsertCardRows,
  upsertCardTokenRows,
  upsertCheckpoint,
  upsertDeckFailure,
  upsertPrintingRows,
} from "../../repo";

const SOURCE = "scryfall:default_cards";

const SOL_RING = {
  name: "Sol Ring",
  nameSlug: "sol-ring",
  mainType: "Artifact",
  typeLine: "Artifact",
  oracleText: "{T}: Add {C}{C}.",
  manaCost: "{1}",
  cmc: 1,
  colors: ["W"],
  colorIdentity: ["U"],
  keywords: ["Flash"],
  power: "1",
  toughness: "2",
  games: ["paper"],
  legalities: { COMMANDER: "legal" },
  reserved: true,
  gameChanger: true,
  version: "v2",
} satisfies CardCreateData;

function printingRow(cardId: number) {
  return {
    cardId,
    scryfallId: "sol-ring-printing",
    setCode: "cmr",
    setName: "Commander Legends",
    collectorNumber: "472",
    isSerialized: true,
    finishes: ["nonfoil", "foil"],
    imageUri: "https://cards.example.test/front.jpg",
    backImageUri: "https://cards.example.test/back.jpg",
    priceUsd: "1.25",
    priceUsdFoil: "2.25",
    priceUsdEtched: "3.25",
    priceEur: "4.25",
    priceEurFoil: "5.25",
    priceEurEtched: "6.25",
    rarity: "Uncommon",
    lang: "ja",
    printedName: "太陽の指輪",
    version: "v2",
  } satisfies PrintingCreateData;
}

describe("upsertCardRows", () => {
  it("rewrites every field of the Card with the same name, slug included", async () => {
    const existing = await seedCard({
      name: "Sol Ring",
      nameSlug: "sol-ring-old",
      version: "v1",
    });

    await upsertCardRows([SOL_RING]);

    expect(await prisma.card.findMany()).toEqual([
      { ...SOL_RING, id: existing.id, updatedAt: expect.any(Date) },
    ]);
  });

  it("does not touch a Card whose version and slug are unchanged", async () => {
    const updatedAt = new Date("2026-01-01");
    await seedCard({
      name: "Sol Ring",
      nameSlug: "sol-ring",
      oracleText: "stored text",
      version: "v2",
      updatedAt,
    });

    await upsertCardRows([SOL_RING]);

    expect(
      await prisma.card.findMany({
        select: { oracleText: true, updatedAt: true },
      }),
    ).toEqual([{ oracleText: "stored text", updatedAt }]);
  });

  it("repairs a missing slug even when the version is unchanged", async () => {
    await seedCard({ name: "Sol Ring", nameSlug: null, version: "v2" });

    await upsertCardRows([SOL_RING]);

    expect(
      await prisma.card.findMany({ select: { nameSlug: true } }),
    ).toEqual([{ nameSlug: "sol-ring" }]);
  });
});

describe("insertCards", () => {
  it("keeps the Card a concurrent batch already committed and inserts the rest", async () => {
    await seedCard({ name: "Sol Ring", version: "committed" });

    await insertCards([
      SOL_RING,
      { ...SOL_RING, name: "Mana Vault", nameSlug: "mana-vault" },
    ]);

    expect(
      await prisma.card.findMany({
        select: { name: true, version: true },
        orderBy: { name: "asc" },
      }),
    ).toEqual([
      { name: "Mana Vault", version: "v2" },
      { name: "Sol Ring", version: "committed" },
    ]);
  });
});

describe("upsertPrintingRows", () => {
  it("rewrites every field of the Printing with the same Scryfall id, prices included", async () => {
    const card = await seedCard();
    const existing = await seedPrinting({
      scryfallId: "sol-ring-printing",
      priceUsd: "0.50",
      version: "v1",
    });
    const next = printingRow(card.id);

    await upsertPrintingRows([next]);

    expect(await prisma.printing.findMany()).toEqual([
      {
        ...next,
        id: existing.id,
        priceUsd: new Prisma.Decimal("1.25"),
        priceUsdFoil: new Prisma.Decimal("2.25"),
        priceUsdEtched: new Prisma.Decimal("3.25"),
        priceEur: new Prisma.Decimal("4.25"),
        priceEurFoil: new Prisma.Decimal("5.25"),
        priceEurEtched: new Prisma.Decimal("6.25"),
      },
    ]);
  });
});

describe("upsertCardTokenRows", () => {
  it("renames a Token the Card already produces and adds it to another Card", async () => {
    const first = await seedCard();
    const second = await seedCard();
    const token = { tokenName: "Tresure", tokenScryfallId: "treasure" };
    await upsertCardTokenRows([{ cardId: first.id, ...token }]);

    await upsertCardTokenRows([
      { cardId: first.id, ...token, tokenName: "Treasure" },
      { cardId: second.id, ...token, tokenName: "Treasure" },
    ]);

    expect(
      await prisma.cardToken.findMany({
        select: { cardId: true, tokenName: true },
        orderBy: { cardId: "asc" },
      }),
    ).toEqual([
      { cardId: first.id, tokenName: "Treasure" },
      { cardId: second.id, tokenName: "Treasure" },
    ]);
  });
});

describe("ingest lock", () => {
  it("rejects a second run on the same source with a unique violation", async () => {
    await createIngestLock(SOURCE, "run-1");

    await expect(createIngestLock(SOURCE, "run-2")).rejects.toMatchObject({
      code: "P2002",
    });
  });

  it("lets only one of two runs take over a stale lock", async () => {
    await prisma.ingestLock.create({
      data: {
        source: SOURCE,
        workflowId: "crashed-run",
        acquiredAt: new Date("2026-01-01"),
      },
    });
    const staleBefore = new Date("2026-01-02");

    const results = await Promise.all([
      stealStaleIngestLock(SOURCE, "run-1", staleBefore),
      stealStaleIngestLock(SOURCE, "run-2", staleBefore),
    ]);

    expect(results.map((r) => r.count).sort()).toEqual([0, 1]);
  });
});

describe("upsertCheckpoint", () => {
  it("records a new run time even when the manifest timestamp is unchanged", async () => {
    const ranAt = new Date("2026-01-01");
    await prisma.ingestCheckpoint.create({
      data: { source: SOURCE, updatedAt: "manifest-1", ranAt },
    });

    await upsertCheckpoint(SOURCE, "manifest-1");

    const checkpoint = await findCheckpointRanAt(SOURCE);
    expect(checkpoint?.ranAt.getTime()).toBeGreaterThan(ranAt.getTime());
  });
});

describe("upsertDeckFailure", () => {
  it("reopens the resolved failure of the same deck with the new reason", async () => {
    const failure = { source: "mtgjson", externalId: "Deck_ONE", details: {} };
    const first = await upsertDeckFailure({ ...failure, reason: "http_404" });
    await resolveDeckFailures("mtgjson", "Deck_ONE");

    await upsertDeckFailure({ ...failure, reason: "unmatched_cards" });

    expect(
      await prisma.ingestDeckFailure.findMany({
        select: { id: true, reason: true, resolved: true },
      }),
    ).toEqual([{ id: first.id, reason: "unmatched_cards", resolved: false }]);
  });
});
