import { prisma } from "@maindeck/db";
import { Format, Zone } from "@maindeck/db/generated/prisma/enums";
import {
  seedCard,
  seedCategory,
  seedDeck,
  seedDeckCard,
} from "@maindeck/lib/__tests__/integration/fixtures";
import { withTransaction, type DbClient } from "@maindeck/lib/db/repo";
import { updateTag } from "next/cache";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { applyChanges } from "../../apply";
import { InvariantViolation } from "../../errors";
import type { PlannedChange } from "../../types";

vi.mock("next/cache", () => ({ updateTag: vi.fn() }));

const mockUpdateTag = vi.mocked(updateTag);

beforeEach(() => {
  mockUpdateTag.mockClear();
});

async function seedCommanderDeck(categoryNames: string[] = []) {
  const deck = await seedDeck({ format: Format.COMMANDER });
  const categories = new Map<string, string>();
  for (const [sortOrder, name] of categoryNames.entries()) {
    const category = await seedCategory({ deckId: deck.id, name, sortOrder });
    categories.set(name, category.id);
  }
  return { deck, categories };
}

function seedSolRing() {
  return seedCard({
    name: "Sol Ring",
    mainType: "Artifact",
    typeLine: "Artifact",
    legalities: { commander: "legal" },
  });
}

function addToMainboard(cardId: number, quantity = 1): PlannedChange {
  return {
    op: "add",
    cardId,
    quantity,
    zone: Zone.MAINBOARD,
    categories: [],
  };
}

async function storedCards(deckId: string) {
  const rows = await prisma.deckCard.findMany({
    where: { deckId },
    orderBy: { id: "asc" },
    include: {
      categoryLinks: {
        orderBy: { position: "asc" },
        include: { deckCategory: true },
      },
    },
  });
  return rows.map((row) => ({
    id: row.id,
    cardId: row.cardId,
    quantity: row.quantity,
    zone: row.zone,
    categories: row.categoryLinks.map((link) => [
      link.position,
      link.deckCategory.name,
    ]),
  }));
}

async function storedChanges(deckId: string) {
  const revisions = await prisma.deckRevision.findMany({ where: { deckId } });
  return revisions.map((revision) => revision.changes);
}

async function expectUntouched(deckId: string) {
  expect(await storedCards(deckId)).toEqual([]);
  expect(await storedChanges(deckId)).toEqual([]);
  expect(mockUpdateTag).not.toHaveBeenCalled();
}

describe("structural rules", () => {
  it("reject Categories outside the MAINBOARD", async () => {
    const { deck } = await seedCommanderDeck(["ramp"]);
    const card = await seedSolRing();

    await expect(
      applyChanges(deck.id, deck.userId, [
        {
          op: "add",
          cardId: card.id,
          quantity: 1,
          zone: Zone.SIDEBOARD,
          categories: ["ramp"],
        },
      ]),
    ).rejects.toThrow(InvariantViolation);

    await expectUntouched(deck.id);
  });

  it("reject a Category the Deck does not have", async () => {
    const { deck } = await seedCommanderDeck(["ramp"]);
    const card = await seedSolRing();

    await expect(
      applyChanges(deck.id, deck.userId, [
        {
          op: "add",
          cardId: card.id,
          quantity: 1,
          zone: Zone.MAINBOARD,
          categories: ["ghost"],
        },
      ]),
    ).rejects.toThrow(InvariantViolation);

    await expectUntouched(deck.id);
  });

  it("reject a DeckCard that belongs to another Deck", async () => {
    const { deck } = await seedCommanderDeck();
    const foreign = await seedDeckCard({
      deckId: (await seedDeck()).id,
      quantity: 1,
    });

    await expect(
      applyChanges(deck.id, deck.userId, [
        { op: "update", deckCardId: foreign.id, quantity: 4 },
      ]),
    ).rejects.toThrow("Not found or unauthorized");

    expect(await storedCards(foreign.deckId)).toMatchObject([
      { id: foreign.id, quantity: 1 },
    ]);
    await expectUntouched(deck.id);
  });

  it("allow extra copies of a basic land in a singleton format", async () => {
    const { deck } = await seedCommanderDeck();
    const forest = await seedCard({
      name: "Forest",
      mainType: "Land",
      typeLine: "Basic Land",
    });
    await seedDeckCard({ deckId: deck.id, cardId: forest.id, quantity: 1 });

    await applyChanges(deck.id, deck.userId, [addToMainboard(forest.id, 4)]);

    expect(await storedCards(deck.id)).toMatchObject([{ quantity: 5 }]);
  });
});

describe("a Deck mutation", () => {
  it("stores the Card with its Revision and invalidates the Deck's tags", async () => {
    const { deck } = await seedCommanderDeck();
    const card = await seedSolRing();

    await applyChanges(deck.id, deck.userId, [addToMainboard(card.id)]);

    expect(await storedCards(deck.id)).toMatchObject([
      {
        cardId: card.id,
        quantity: 1,
        zone: Zone.MAINBOARD,
        categories: [],
      },
    ]);
    expect(await storedChanges(deck.id)).toEqual([
      [
        {
          cardId: card.id,
          cardName: "Sol Ring",
          zone: Zone.MAINBOARD,
          categories: [],
          delta: 1,
        },
      ],
    ]);
    expect(mockUpdateTag.mock.calls.flat().sort()).toEqual(
      [
        `deck:${deck.id}`,
        `deck:${deck.id}:revisions`,
        `prefetch:deck/${deck.id}`,
      ].sort(),
    );
  });

  it("keeps the Card when its Revision cannot be written", async () => {
    const { deck } = await seedCommanderDeck();
    const row = await seedDeckCard({ deckId: deck.id, quantity: 1 });

    await expect(
      applyChanges(
        deck.id,
        "\u0000",
        [{ op: "remove", deckCardId: row.id }],
        { skipMerge: true },
      ),
    ).rejects.toThrow();

    expect(await storedCards(deck.id)).toMatchObject([
      { id: row.id, quantity: 1 },
    ]);
    expect(await storedChanges(deck.id)).toEqual([]);
    expect(mockUpdateTag).not.toHaveBeenCalled();
  });

  it("records a separate Revision inside the merge window when merging is skipped", async () => {
    const { deck } = await seedCommanderDeck();
    const card = await seedSolRing();
    await applyChanges(deck.id, deck.userId, [addToMainboard(card.id)]);

    await applyChanges(deck.id, deck.userId, [addToMainboard(card.id)], {
      skipMerge: true,
    });

    expect(await storedChanges(deck.id)).toHaveLength(2);
  });

  it("stores the Card without a Revision when the Revision is skipped", async () => {
    const { deck } = await seedCommanderDeck();
    const card = await seedSolRing();

    await applyChanges(deck.id, deck.userId, [addToMainboard(card.id)], {
      skipRevision: true,
    });

    expect(await storedCards(deck.id)).toHaveLength(1);
    expect(await storedChanges(deck.id)).toEqual([]);
  });

  it("leaves cache tags alone when invalidation is skipped", async () => {
    const { deck } = await seedCommanderDeck();
    const card = await seedSolRing();

    await applyChanges(deck.id, deck.userId, [addToMainboard(card.id)], {
      skipCacheInvalidation: true,
    });

    expect(await storedCards(deck.id)).toHaveLength(1);
    expect(mockUpdateTag).not.toHaveBeenCalled();
  });

  it("does not even look up the Deck when there are no changes", async () => {
    await expect(
      applyChanges("missing-deck", "user", []),
    ).resolves.toBeUndefined();

    expect(mockUpdateTag).not.toHaveBeenCalled();
  });
});

describe("quantity changes", () => {
  it("to zero remove the DeckCard", async () => {
    const { deck } = await seedCommanderDeck();
    const row = await seedDeckCard({ deckId: deck.id, quantity: 4 });

    await applyChanges(deck.id, deck.userId, [
      { op: "update", deckCardId: row.id, quantity: 0 },
    ]);

    expect(await storedCards(deck.id)).toEqual([]);
  });

  it("keep the DeckCard's Category memberships", async () => {
    const { deck, categories } = await seedCommanderDeck(["ramp"]);
    const row = await seedDeckCard({
      deckId: deck.id,
      quantity: 2,
      categoryLinks: {
        create: [{ deckCategoryId: categories.get("ramp")!, position: 0 }],
      },
    });

    await applyChanges(deck.id, deck.userId, [
      { op: "update", deckCardId: row.id, quantity: 7 },
    ]);

    expect(await storedCards(deck.id)).toMatchObject([
      { id: row.id, quantity: 7, categories: [[0, "ramp"]] },
    ]);
  });

  it("from adding a Card already in the Zone raise the existing DeckCard", async () => {
    const { deck } = await seedCommanderDeck();
    const row = await seedDeckCard({ deckId: deck.id, quantity: 1 });

    await applyChanges(deck.id, deck.userId, [addToMainboard(row.cardId, 2)]);

    expect(await storedCards(deck.id)).toMatchObject([
      { id: row.id, quantity: 3 },
    ]);
  });
});

describe("moving a DeckCard", () => {
  it("to an empty Zone keeps the same row", async () => {
    const { deck } = await seedCommanderDeck();
    const row = await seedDeckCard({ deckId: deck.id, quantity: 1 });

    await applyChanges(deck.id, deck.userId, [
      {
        op: "move",
        deckCardId: row.id,
        zone: Zone.SIDEBOARD,
        categories: [],
      },
    ]);

    expect(await storedCards(deck.id)).toMatchObject([
      { id: row.id, quantity: 1, zone: Zone.SIDEBOARD },
    ]);
  });

  it("onto the same Card in the target Zone merges the two rows", async () => {
    const { deck } = await seedCommanderDeck();
    const source = await seedDeckCard({ deckId: deck.id, quantity: 2 });
    const target = await seedDeckCard({
      deckId: deck.id,
      cardId: source.cardId,
      quantity: 1,
      zone: Zone.SIDEBOARD,
    });

    await applyChanges(deck.id, deck.userId, [
      {
        op: "move",
        deckCardId: source.id,
        zone: Zone.SIDEBOARD,
        categories: [],
      },
    ]);

    expect(await storedCards(deck.id)).toMatchObject([
      { id: target.id, quantity: 3, zone: Zone.SIDEBOARD },
    ]);
  });

  it("to where it already is records no Revision", async () => {
    const { deck } = await seedCommanderDeck();
    const row = await seedDeckCard({ deckId: deck.id, quantity: 1 });

    await applyChanges(deck.id, deck.userId, [
      {
        op: "move",
        deckCardId: row.id,
        zone: Zone.MAINBOARD,
        categories: [],
      },
    ]);

    expect(await storedCards(deck.id)).toMatchObject([
      { id: row.id, quantity: 1, zone: Zone.MAINBOARD },
    ]);
    expect(await storedChanges(deck.id)).toEqual([]);
  });
});

describe("Category memberships", () => {
  async function seedCategorized(names: string[], memberOf: string[]) {
    const { deck, categories } = await seedCommanderDeck(names);
    const card = await seedSolRing();
    const row = await seedDeckCard({
      deckId: deck.id,
      cardId: card.id,
      quantity: 1,
      categoryLinks: {
        create: memberOf.map((name, position) => ({
          deckCategoryId: categories.get(name)!,
          position,
        })),
      },
    });
    const recategorize = (next: string[], tx?: DbClient) =>
      applyChanges(
        deck.id,
        deck.userId,
        [
          {
            op: "move",
            deckCardId: row.id,
            zone: Zone.MAINBOARD,
            categories: next,
          },
        ],
        tx && { tx },
      );
    return { deck, card, row, recategorize };
  }

  it("of an added Card follow the requested order, primary first", async () => {
    const { deck } = await seedCommanderDeck(["ramp", "rocks"]);
    const card = await seedSolRing();

    await applyChanges(deck.id, deck.userId, [
      {
        op: "add",
        cardId: card.id,
        quantity: 1,
        zone: Zone.MAINBOARD,
        categories: ["rocks", "ramp"],
      },
    ]);

    expect(await storedCards(deck.id)).toMatchObject([
      {
        categories: [
          [0, "rocks"],
          [1, "ramp"],
        ],
      },
    ]);
  });

  it("are replaced on the same row and recorded as a zero-delta Revision", async () => {
    const { deck, card, row, recategorize } = await seedCategorized(
      ["ramp", "rocks"],
      ["rocks"],
    );

    await recategorize(["ramp"]);

    expect(await storedCards(deck.id)).toMatchObject([
      { id: row.id, quantity: 1, categories: [[0, "ramp"]] },
    ]);
    expect(await storedChanges(deck.id)).toEqual([
      [
        {
          cardId: card.id,
          cardName: "Sol Ring",
          zone: Zone.MAINBOARD,
          categories: ["ramp"],
          previousCategories: ["rocks"],
          delta: 0,
        },
      ],
    ]);
  });

  it("change the DeckCard's updatedAt even when nothing else on the row changes", async () => {
    const { row, recategorize } = await seedCategorized(
      ["ramp", "rocks"],
      ["rocks"],
    );
    const longAgo = new Date("2020-01-01T00:00:00Z");
    await prisma.deckCard.update({
      where: { id: row.id },
      data: { updatedAt: longAgo },
    });

    await recategorize(["ramp"]);

    const stored = await prisma.deckCard.findUniqueOrThrow({
      where: { id: row.id },
    });
    expect(stored.updatedAt.getTime()).toBeGreaterThan(longAgo.getTime());
  });

  it("are renumbered from zero when replaced", async () => {
    const { deck, recategorize } = await seedCategorized(
      ["ramp", "rocks", "staples"],
      ["ramp"],
    );

    await recategorize(["staples", "ramp", "rocks"]);

    expect(await storedCards(deck.id)).toMatchObject([
      {
        categories: [
          [0, "staples"],
          [1, "ramp"],
          [2, "rocks"],
        ],
      },
    ]);
  });

  it("can all be cleared", async () => {
    const { deck, row, recategorize } = await seedCategorized(
      ["ramp"],
      ["ramp"],
    );

    await recategorize([]);

    expect(await storedCards(deck.id)).toMatchObject([
      { id: row.id, categories: [] },
    ]);
  });

  it("stay as they were when a Category is deleted while the change is applied", async () => {
    const { deck, recategorize } = await seedCategorized(
      ["ramp", "rocks"],
      ["rocks"],
    );
    const deletesRampBeforeLookup = prisma.$extends({
      query: {
        deckCategory: {
          async findMany({ args, query }) {
            await prisma.deckCategory.deleteMany({
              where: { deckId: deck.id, name: "ramp" },
            });
            return query(args);
          },
        },
      },
    });

    await expect(
      recategorize(["ramp"], deletesRampBeforeLookup as unknown as DbClient),
    ).rejects.toThrow('Category "ramp" not found in deck');

    expect(await storedCards(deck.id)).toMatchObject([
      { categories: [[0, "rocks"]] },
    ]);
  });
});

describe("a caller's transaction", () => {
  it("holds the snapshot read and every write, so rolling it back undoes them", async () => {
    const { deck } = await seedCommanderDeck();

    await expect(
      withTransaction(async (tx) => {
        const uncommitted = await tx.card.create({
          data: { name: "Sol Ring", mainType: "Artifact" },
        });
        await applyChanges(
          deck.id,
          deck.userId,
          [addToMainboard(uncommitted.id)],
          { tx },
        );
        expect(await tx.deckCard.count({ where: { deckId: deck.id } })).toBe(1);
        expect(
          await tx.deckRevision.count({ where: { deckId: deck.id } }),
        ).toBe(1);
        throw new Error("caller failed");
      }),
    ).rejects.toThrow("caller failed");

    expect(await storedCards(deck.id)).toEqual([]);
    expect(await storedChanges(deck.id)).toEqual([]);
  });
});
