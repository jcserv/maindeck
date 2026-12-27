import { prisma } from "@maindeck/db";
import {
  seedCard,
  seedCategory,
  seedDeck,
  seedDeckCard,
  seedPrinting,
} from "@maindeck/lib/__tests__/integration/fixtures";
import { describe, expect, it } from "vitest";
import {
  deleteDeckCard,
  findCategoryMemberCards,
  findDeckCardWithCategories,
  findDeckCardsByIdsWithCategories,
  findDeckCardsWithPrintings,
  findDistinctDeckCardIds,
  updateDeckCardPrintings,
} from "../../repo";

const FIRST_PRINTING_ID = 2_000_000_000;

async function seedDeckCardWithSecondaryStoredFirst() {
  const deck = await seedDeck();
  const ramp = await seedCategory({ deckId: deck.id, name: "Ramp" });
  const removal = await seedCategory({ deckId: deck.id, name: "Removal" });
  const deckCard = await seedDeckCard({
    deckId: deck.id,
    categoryLinks: {
      create: [
        { deckCategoryId: ramp.id, position: 1 },
        { deckCategoryId: removal.id, position: 0 },
      ],
    },
  });
  return { deck, deckCard };
}

describe("findDeckCardsWithPrintings", () => {
  it("lists each Card's Printings by id, so the canonical first Printing leads", async () => {
    const card = await seedCard();
    for (const offset of [2, 0, 1]) {
      await seedPrinting({ id: FIRST_PRINTING_ID + offset, cardId: card.id });
    }
    const deck = await seedDeck();
    await seedDeckCard({ deckId: deck.id, cardId: card.id });

    const [deckCard] = await findDeckCardsWithPrintings(deck.id);

    expect(deckCard?.card.printings.map((p) => p.id)).toEqual([
      FIRST_PRINTING_ID,
      FIRST_PRINTING_ID + 1,
      FIRST_PRINTING_ID + 2,
    ]);
  });
});

describe("Category memberships of a DeckCard", () => {
  it("come back primary first from every read", async () => {
    const { deck, deckCard } = await seedDeckCardWithSecondaryStoredFirst();

    const reads = [
      await findDeckCardWithCategories(deckCard.id),
      ...(await findDeckCardsByIdsWithCategories(deck.id, [deckCard.id])),
      ...(await findCategoryMemberCards(deck.id, "Ramp")),
    ];

    expect(
      reads.map((r) => r?.categoryLinks.map((l) => l.deckCategory.name)),
    ).toEqual([
      ["Removal", "Ramp"],
      ["Removal", "Ramp"],
      ["Removal", "Ramp"],
    ]);
  });

  it("disappear with the DeckCard while the Categories stay", async () => {
    const { deckCard } = await seedDeckCardWithSecondaryStoredFirst();

    await deleteDeckCard(deckCard.id);

    expect(await prisma.deckCardCategory.count()).toBe(0);
    expect(await prisma.deckCategory.count()).toBe(2);
  });
});

describe("findDistinctDeckCardIds", () => {
  it("lists a Card once when it sits in two Zones", async () => {
    const deck = await seedDeck();
    const card = await seedCard();
    await seedDeckCard({ deckId: deck.id, cardId: card.id });
    await seedDeckCard({
      deckId: deck.id,
      cardId: card.id,
      zone: "SIDEBOARD",
    });

    expect(await findDistinctDeckCardIds(deck.id)).toEqual([
      { cardId: card.id },
    ]);
  });
});

describe("updateDeckCardPrintings", () => {
  it("repins no DeckCard when one of them is gone", async () => {
    const deck = await seedDeck();
    const printing = await seedPrinting();
    const deckCard = await seedDeckCard({
      deckId: deck.id,
      cardId: printing.cardId,
    });

    await expect(
      updateDeckCardPrintings([
        { id: deckCard.id, printingId: printing.id, isFoil: true },
        { id: "removed-deck-card", printingId: printing.id, isFoil: true },
      ]),
    ).rejects.toThrow();

    expect(
      await prisma.deckCard.findUnique({
        where: { id: deckCard.id },
        select: { printingId: true, isFoil: true },
      }),
    ).toEqual({ printingId: null, isFoil: false });
  });
});
