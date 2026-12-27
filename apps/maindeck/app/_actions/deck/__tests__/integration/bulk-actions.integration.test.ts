import { prisma } from "@maindeck/db";
import { Zone } from "@maindeck/db/generated/prisma/enums";
import {
  seedCategory,
  seedDeck,
  seedDeckCard,
} from "@maindeck/lib/__tests__/integration/fixtures";
import { describe, expect, it } from "vitest";
import {
  invalidatedTags,
  signInNewUser,
} from "../../../__tests__/integration/request";
import { applyBulkCardAction } from "../../bulk-actions";

async function seedOwnedDeck() {
  const user = await signInNewUser();
  const deck = await seedDeck({ userId: user.id });
  const ramp = await seedCategory({ deckId: deck.id, name: "ramp" });
  await seedCategory({ deckId: deck.id, name: "draw", sortOrder: 1 });
  return { deck, ramp };
}

async function storedPlacement(deckCardId: string) {
  const row = await prisma.deckCard.findUniqueOrThrow({
    where: { id: deckCardId },
    include: {
      categoryLinks: {
        orderBy: { position: "asc" },
        include: { deckCategory: true },
      },
    },
  });
  return {
    zone: row.zone,
    categories: row.categoryLinks.map((link) => link.deckCategory.name),
  };
}

describe("a bulk action on selected DeckCards", () => {
  it("makes the named Category primary, from any Zone, in one Revision", async () => {
    const { deck, ramp } = await seedOwnedDeck();
    const main = await seedDeckCard({
      deckId: deck.id,
      quantity: 1,
      categoryLinks: { create: [{ deckCategoryId: ramp.id, position: 0 }] },
    });
    const side = await seedDeckCard({
      deckId: deck.id,
      quantity: 1,
      zone: Zone.SIDEBOARD,
    });
    const foreign = await seedDeckCard({
      deckId: (await seedDeck()).id,
      quantity: 1,
      zone: Zone.SIDEBOARD,
    });

    await applyBulkCardAction(
      deck.id,
      [
        { deckCardId: main.id },
        { deckCardId: side.id },
        { deckCardId: foreign.id },
      ],
      { kind: "setPrimaryCategory", category: "  Draw " },
    );

    expect(await storedPlacement(main.id)).toEqual({
      zone: Zone.MAINBOARD,
      categories: ["draw", "ramp"],
    });
    expect(await storedPlacement(side.id)).toEqual({
      zone: Zone.MAINBOARD,
      categories: ["draw"],
    });
    expect(await storedPlacement(foreign.id)).toEqual({
      zone: Zone.SIDEBOARD,
      categories: [],
    });
    expect(await prisma.deckRevision.count()).toBe(1);
  });

  it("leaves a DeckCard uncategorized when no Category is made primary", async () => {
    const { deck, ramp } = await seedOwnedDeck();
    const row = await seedDeckCard({
      deckId: deck.id,
      quantity: 1,
      categoryLinks: { create: [{ deckCategoryId: ramp.id, position: 0 }] },
    });

    await applyBulkCardAction(deck.id, [{ deckCardId: row.id }], {
      kind: "setPrimaryCategory",
      category: null,
    });

    expect(await storedPlacement(row.id)).toEqual({
      zone: Zone.MAINBOARD,
      categories: [],
    });
  });

  it("matches the Category to add regardless of case and spacing", async () => {
    const { deck, ramp } = await seedOwnedDeck();
    const row = await seedDeckCard({
      deckId: deck.id,
      quantity: 1,
      categoryLinks: { create: [{ deckCategoryId: ramp.id, position: 0 }] },
    });

    await applyBulkCardAction(deck.id, [{ deckCardId: row.id }], {
      kind: "addCategory",
      category: " DRAW  ",
    });

    expect(await storedPlacement(row.id)).toEqual({
      zone: Zone.MAINBOARD,
      categories: ["ramp", "draw"],
    });
  });

  it("records nothing when every DeckCard is already where it should be", async () => {
    const { deck } = await seedOwnedDeck();
    const row = await seedDeckCard({
      deckId: deck.id,
      quantity: 1,
      zone: Zone.SIDEBOARD,
    });

    await applyBulkCardAction(deck.id, [{ deckCardId: row.id }], {
      kind: "moveZone",
      zone: Zone.SIDEBOARD,
    });

    expect(
      await prisma.deckCard.findUniqueOrThrow({ where: { id: row.id } }),
    ).toEqual(row);
    expect(await prisma.deckRevision.count()).toBe(0);
    expect(invalidatedTags()).toEqual([]);
  });

  it("does not find someone else's Deck", async () => {
    const deck = await seedDeck();
    const row = await seedDeckCard({ deckId: deck.id, quantity: 1 });
    await signInNewUser();

    await expect(
      applyBulkCardAction(deck.id, [{ deckCardId: row.id }], {
        kind: "remove",
      }),
    ).rejects.toThrow("NEXT_NOT_FOUND");

    expect(
      await prisma.deckCard.findUniqueOrThrow({ where: { id: row.id } }),
    ).toEqual(row);
  });
});
