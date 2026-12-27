import { prisma } from "@maindeck/db";
import {
  seedCategory,
  seedDeck,
  seedDeckCard,
} from "@maindeck/lib/__tests__/integration/fixtures";
import { findDeckCardWithCategories } from "@maindeck/lib/deck/card/repo";
import { describe, expect, it } from "vitest";
import {
  createCategories,
  deleteCategory,
  findLastCategoryOrder,
  updateCategoryOrders,
  upsertCategory,
} from "../../repo";

function readCategories(deckId: string) {
  return prisma.deckCategory.findMany({
    where: { deckId },
    select: { name: true, sortOrder: true },
    orderBy: { sortOrder: "asc" },
  });
}

describe("findLastCategoryOrder", () => {
  it("returns the highest sort order in the Deck, ignoring other Decks", async () => {
    const deck = await seedDeck();
    const other = await seedDeck();
    await seedCategory({ deckId: deck.id, name: "Ramp", sortOrder: 1 });
    await seedCategory({ deckId: deck.id, name: "Removal", sortOrder: 5 });
    await seedCategory({ deckId: deck.id, name: "Draw", sortOrder: 3 });
    await seedCategory({ deckId: other.id, name: "Ramp", sortOrder: 9 });

    expect(await findLastCategoryOrder(deck.id)).toEqual({ sortOrder: 5 });
  });
});

describe("registering a Category name the Deck already has", () => {
  it("keeps the existing Category in place and adds only the new names", async () => {
    const deck = await seedDeck();
    await seedCategory({ deckId: deck.id, name: "Ramp", sortOrder: 0 });

    await createCategories([
      { deckId: deck.id, name: "Ramp", sortOrder: 7 },
      { deckId: deck.id, name: "Removal", sortOrder: 8 },
    ]);

    expect(await readCategories(deck.id)).toEqual([
      { name: "Ramp", sortOrder: 0 },
      { name: "Removal", sortOrder: 8 },
    ]);
  });

  it("resolves an upsert to the existing Category without moving it", async () => {
    const deck = await seedDeck();
    const ramp = await seedCategory({
      deckId: deck.id,
      name: "Ramp",
      sortOrder: 2,
    });

    const upserted = await upsertCategory({
      deckId: deck.id,
      name: "Ramp",
      sortOrder: 0,
    });

    expect(upserted).toEqual({ id: ramp.id });
    expect(await readCategories(deck.id)).toEqual([
      { name: "Ramp", sortOrder: 2 },
    ]);
  });
});

describe("updateCategoryOrders", () => {
  it("leaves every Category in place when one of them is gone", async () => {
    const deck = await seedDeck();
    const ramp = await seedCategory({
      deckId: deck.id,
      name: "Ramp",
      sortOrder: 0,
    });
    const removal = await seedCategory({
      deckId: deck.id,
      name: "Removal",
      sortOrder: 1,
    });

    await expect(
      updateCategoryOrders([removal.id, ramp.id, "removed-category"]),
    ).rejects.toThrow();

    expect(await readCategories(deck.id)).toEqual([
      { name: "Ramp", sortOrder: 0 },
      { name: "Removal", sortOrder: 1 },
    ]);
  });
});

describe("deleteCategory", () => {
  it("keeps the DeckCard and promotes its next membership to primary", async () => {
    const deck = await seedDeck();
    const removal = await seedCategory({ deckId: deck.id, name: "Removal" });
    const ramp = await seedCategory({ deckId: deck.id, name: "Ramp" });
    const deckCard = await seedDeckCard({
      deckId: deck.id,
      categoryLinks: {
        create: [
          { deckCategoryId: removal.id, position: 0 },
          { deckCategoryId: ramp.id, position: 1 },
        ],
      },
    });

    await deleteCategory(removal.id);

    const kept = await findDeckCardWithCategories(deckCard.id);
    expect(kept?.categoryLinks.map((l) => l.deckCategory.name)).toEqual([
      "Ramp",
    ]);
  });
});
