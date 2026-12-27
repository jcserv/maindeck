import { prisma } from "@maindeck/db";
import {
  seedCategory,
  seedDeck,
  seedDeckCard,
  seedPrinting,
} from "@maindeck/lib/__tests__/integration/fixtures";
import { withTransaction } from "@maindeck/lib/db/repo";
import { describe, expect, it } from "vitest";
import {
  acquireDeckAdvisoryLock,
  deleteDeck,
  findDeckForCollaboratePage,
  findDeckForDuplicate,
  findDeckForHistoryPage,
  findDeckForSnapshot,
  findPackageWithCards,
} from "../../repo";

async function countWaitingAdvisoryLocks(): Promise<number> {
  const [row] = await prisma.$queryRaw<{ waiting: number }[]>`
    SELECT count(*)::int AS waiting
    FROM pg_locks
    WHERE locktype = 'advisory'
      AND NOT granted
      AND database = (
        SELECT oid FROM pg_database WHERE datname = current_database()
      )`;
  return row?.waiting ?? 0;
}

async function holdDeckLock(deckId: string) {
  const acquired = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const transaction = withTransaction(async (tx) => {
    await acquireDeckAdvisoryLock(deckId, tx);
    acquired.resolve();
    await release.promise;
  });
  await Promise.race([acquired.promise, transaction]);
  return {
    release: () => {
      release.resolve();
      return transaction;
    },
  };
}

describe("findDeckForSnapshot", () => {
  it("lists DeckCards by id, whatever order they were added in", async () => {
    const deck = await seedDeck();
    await seedDeckCard({ id: "deck-card-c", deckId: deck.id });
    await seedDeckCard({ id: "deck-card-a", deckId: deck.id });
    await seedDeckCard({ id: "deck-card-b", deckId: deck.id });

    const snapshot = await findDeckForSnapshot(deck.id);

    expect(snapshot?.cards.map((c) => c.id)).toEqual([
      "deck-card-a",
      "deck-card-b",
      "deck-card-c",
    ]);
  });

  it("lists a DeckCard's primary Category before its secondary ones", async () => {
    const deck = await seedDeck();
    const ramp = await seedCategory({ deckId: deck.id, name: "Ramp" });
    const removal = await seedCategory({ deckId: deck.id, name: "Removal" });
    const draw = await seedCategory({ deckId: deck.id, name: "Draw" });
    await seedDeckCard({
      deckId: deck.id,
      categoryLinks: {
        create: [
          { deckCategoryId: draw.id, position: 2 },
          { deckCategoryId: removal.id, position: 0 },
          { deckCategoryId: ramp.id, position: 1 },
        ],
      },
    });

    const snapshot = await findDeckForSnapshot(deck.id);

    expect(
      snapshot?.cards[0]?.categoryLinks.map((l) => l.deckCategory.name),
    ).toEqual(["Removal", "Ramp", "Draw"]);
  });
});

describe("findDeckForDuplicate", () => {
  it("carries the pinned Printing, foil finish and Category positions a copy needs", async () => {
    const deck = await seedDeck();
    const printing = await seedPrinting({ finishes: ["foil"] });
    const removal = await seedCategory({
      deckId: deck.id,
      name: "Removal",
      sortOrder: 1,
    });
    await seedCategory({ deckId: deck.id, name: "Ramp", sortOrder: 0 });
    await seedDeckCard({
      deckId: deck.id,
      cardId: printing.cardId,
      printingId: printing.id,
      isFoil: true,
      quantity: 3,
      categoryLinks: { create: { deckCategoryId: removal.id, position: 4 } },
    });

    const original = await findDeckForDuplicate(deck.id);

    expect(original?.cards).toEqual([
      {
        cardId: printing.cardId,
        quantity: 3,
        zone: "MAINBOARD",
        isFoil: true,
        printingId: printing.id,
        categoryLinks: [{ position: 4, deckCategory: { name: "Removal" } }],
      },
    ]);
    expect(original?.categories).toEqual([
      { name: "Ramp", sortOrder: 0 },
      { name: "Removal", sortOrder: 1 },
    ]);
  });
});

describe("findPackageWithCards", () => {
  it("lists cards as they were added, Categories by sort order and the primary Category first", async () => {
    const pkg = await seedDeck({ kind: "PACKAGE" });
    const removal = await seedCategory({
      deckId: pkg.id,
      name: "Removal",
      sortOrder: 1,
    });
    const ramp = await seedCategory({
      deckId: pkg.id,
      name: "Ramp",
      sortOrder: 0,
    });
    const later = await seedDeckCard({
      deckId: pkg.id,
      createdAt: new Date("2026-01-02"),
      categoryLinks: {
        create: [
          { deckCategoryId: ramp.id, position: 1 },
          { deckCategoryId: removal.id, position: 0 },
        ],
      },
    });
    const earlier = await seedDeckCard({
      deckId: pkg.id,
      createdAt: new Date("2026-01-01"),
    });

    const found = await findPackageWithCards(pkg.id);

    expect(found?.cards.map((c) => c.cardId)).toEqual([
      earlier.cardId,
      later.cardId,
    ]);
    expect(found?.categories.map((c) => c.name)).toEqual(["Ramp", "Removal"]);
    expect(
      found?.cards[1]?.categoryLinks.map((l) => l.deckCategory.name),
    ).toEqual(["Removal", "Ramp"]);
  });
});

describe("findDeckForCollaboratePage", () => {
  it("carries the owner and collaboration setting that decide who may open the page", async () => {
    await seedDeck();
    const deck = await seedDeck({
      name: "Shared brew",
      collaborationEnabled: true,
    });

    expect(await findDeckForCollaboratePage(deck.id)).toEqual({
      id: deck.id,
      name: "Shared brew",
      userId: deck.userId,
      collaborationEnabled: true,
    });
  });

  it("returns null for a missing Deck, so the page can answer with a 404", async () => {
    await seedDeck();

    expect(await findDeckForCollaboratePage("missing-deck")).toBeNull();
  });
});

describe("findDeckForHistoryPage", () => {
  it("carries the owner and Visibility that decide who may open the page", async () => {
    await seedDeck();
    const deck = await seedDeck({
      name: "Linked brew",
      visibility: "UNLISTED",
    });

    expect(await findDeckForHistoryPage(deck.id)).toEqual({
      id: deck.id,
      name: "Linked brew",
      userId: deck.userId,
      visibility: "UNLISTED",
    });
  });

  it("returns null for a missing Deck, so the page can answer with a 404", async () => {
    await seedDeck();

    expect(await findDeckForHistoryPage("missing-deck")).toBeNull();
  });
});

describe("deleteDeck", () => {
  it("removes the Deck's cards and Categories but keeps its forks, detached", async () => {
    const deck = await seedDeck();
    const category = await seedCategory({ deckId: deck.id, name: "Ramp" });
    await seedDeckCard({
      deckId: deck.id,
      categoryLinks: { create: { deckCategoryId: category.id } },
    });
    const fork = await seedDeck({ forkedFromId: deck.id });
    const forkedCard = await seedDeckCard({ deckId: fork.id });

    await deleteDeck(deck.id);

    expect(
      await prisma.deck.findMany({ select: { id: true, forkedFromId: true } }),
    ).toEqual([{ id: fork.id, forkedFromId: null }]);
    expect(await prisma.deckCard.findMany({ select: { id: true } })).toEqual([
      { id: forkedCard.id },
    ]);
    expect(await prisma.deckCategory.count()).toBe(0);
    expect(await prisma.deckCardCategory.count()).toBe(0);
  });
});

describe("acquireDeckAdvisoryLock", () => {
  it("makes a second transaction on the same Deck wait until the first one ends", async () => {
    const holder = await holdDeckLock("deck-a");
    const events: string[] = [];
    const waiter = withTransaction(async (tx) => {
      await acquireDeckAdvisoryLock("deck-a", tx);
      events.push("second transaction holds the lock");
    });

    try {
      await expect
        .poll(countWaitingAdvisoryLocks, { timeout: 3_000 })
        .toBe(1);
      events.push("first transaction ends");
    } finally {
      await Promise.all([holder.release(), waiter]);
    }

    expect(events).toEqual([
      "first transaction ends",
      "second transaction holds the lock",
    ]);
  });

  it("does not block a transaction on another Deck", async () => {
    const holder = await holdDeckLock("deck-a");
    const events: string[] = [];

    const other = withTransaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL lock_timeout = '1s'`;
      await acquireDeckAdvisoryLock("deck-b", tx);
      events.push("other Deck locked");
    });
    await other.finally(() => {
      events.push("first transaction ends");
      return holder.release();
    });

    expect(events).toEqual(["other Deck locked", "first transaction ends"]);
  });
});
