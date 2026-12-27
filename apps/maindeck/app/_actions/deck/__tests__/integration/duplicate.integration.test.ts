import { prisma } from "@maindeck/db";
import {
  DeckKind,
  Format,
  Visibility,
  Zone,
} from "@maindeck/db/generated/prisma/enums";
import {
  seedCategory,
  seedDeck,
  seedDeckCard,
  seedPrinting,
} from "@maindeck/lib/__tests__/integration/fixtures";
import { describe, expect, it } from "vitest";
import {
  invalidatedTags,
  signInNewUser,
} from "../../../__tests__/integration/request";
import { duplicateDeck } from "../../duplicate";

async function storedCopy(id: string) {
  const copy = await prisma.deck.findUniqueOrThrow({
    where: { id },
    include: {
      categories: { orderBy: { sortOrder: "asc" } },
      cards: {
        orderBy: { zone: "asc" },
        include: {
          categoryLinks: {
            orderBy: { position: "asc" },
            include: { deckCategory: true },
          },
        },
      },
    },
  });
  return {
    ...copy,
    categories: copy.categories.map(({ name, sortOrder }) => [sortOrder, name]),
    cards: copy.cards.map((card) => ({
      cardId: card.cardId,
      quantity: card.quantity,
      zone: card.zone,
      printingId: card.printingId,
      isFoil: card.isFoil,
      categories: card.categoryLinks.map(({ position, deckCategory }) => [
        position,
        deckCategory.name,
        deckCategory.deckId,
      ]),
    })),
  };
}

describe("duplicating an owned Deck", () => {
  it("copies its Cards, Printings, Zones and Categories into a private Fork", async () => {
    const user = await signInNewUser();
    const source = await seedDeck({
      userId: user.id,
      name: "My Deck",
      description: "Cool deck",
      format: Format.MODERN,
      visibility: Visibility.PRIVATE,
    });
    const ramp = await seedCategory({
      deckId: source.id,
      name: "ramp",
      sortOrder: 0,
    });
    const removal = await seedCategory({
      deckId: source.id,
      name: "removal",
      sortOrder: 1,
    });
    const main = await seedDeckCard({
      deckId: source.id,
      quantity: 2,
      zone: Zone.MAINBOARD,
      categoryLinks: {
        create: [
          { deckCategoryId: removal.id, position: 1 },
          { deckCategoryId: ramp.id, position: 0 },
        ],
      },
    });
    const printing = await seedPrinting({ finishes: ["foil"] });
    const side = await seedDeckCard({
      deckId: source.id,
      cardId: printing.cardId,
      printingId: printing.id,
      isFoil: true,
      quantity: 1,
      zone: Zone.SIDEBOARD,
    });
    const commander = await seedDeckCard({
      deckId: source.id,
      quantity: 1,
      zone: Zone.COMMANDER,
    });

    const { id } = await duplicateDeck(source.id);

    const copy = await storedCopy(id);
    expect(copy).toMatchObject({
      userId: user.id,
      name: "My Deck (Copy)",
      description: "Cool deck",
      format: Format.MODERN,
      visibility: Visibility.PRIVATE,
      forkedFromId: source.id,
      categories: [
        [0, "ramp"],
        [1, "removal"],
      ],
    });
    expect(copy.cards).toHaveLength(3);
    expect(copy.cards).toEqual(
      expect.arrayContaining([
        {
          cardId: main.cardId,
          quantity: 2,
          zone: Zone.MAINBOARD,
          printingId: null,
          isFoil: false,
          categories: [
            [0, "ramp", id],
            [1, "removal", id],
          ],
        },
        {
          cardId: side.cardId,
          quantity: 1,
          zone: Zone.SIDEBOARD,
          printingId: printing.id,
          isFoil: true,
          categories: [],
        },
        {
          cardId: commander.cardId,
          quantity: 1,
          zone: Zone.COMMANDER,
          printingId: null,
          isFoil: false,
          categories: [],
        },
      ]),
    );
    expect(invalidatedTags()).toEqual([
      "deck-list",
      "decks:public",
      `deck:${id}`,
      `deck:${source.id}:forks`,
    ]);
  });

  it.each([
    { source: DeckKind.PACKAGE, copy: DeckKind.PACKAGE },
    { source: DeckKind.WISHLIST, copy: DeckKind.DECK },
    { source: DeckKind.DECK, copy: DeckKind.DECK },
  ])("turns a $source into a $copy", async ({ source, copy }) => {
    const user = await signInNewUser();
    const deck = await seedDeck({ userId: user.id, kind: source });

    const { id } = await duplicateDeck(deck.id);

    expect(await storedCopy(id)).toMatchObject({ kind: copy });
  });

  it("makes the copy PRIVATE even when the source is PUBLIC", async () => {
    const user = await signInNewUser();
    const deck = await seedDeck({
      userId: user.id,
      visibility: Visibility.PUBLIC,
    });

    const { id } = await duplicateDeck(deck.id);

    expect(await storedCopy(id)).toMatchObject({
      visibility: Visibility.PRIVATE,
    });
  });

  it("invalidates the Fork list of every ancestor", async () => {
    const user = await signInNewUser();
    const grandparent = await seedDeck({ userId: user.id });
    const parent = await seedDeck({
      userId: user.id,
      forkedFromId: grandparent.id,
    });
    const source = await seedDeck({ userId: user.id, forkedFromId: parent.id });

    await duplicateDeck(source.id);

    expect(invalidatedTags().filter((tag) => tag.endsWith(":forks"))).toEqual([
      `deck:${source.id}:forks`,
      `deck:${parent.id}:forks`,
      `deck:${grandparent.id}:forks`,
    ]);
  });

  it("drops a membership whose Category is not in the source Deck's own list", async () => {
    const user = await signInNewUser();
    const source = await seedDeck({ userId: user.id });
    const ramp = await seedCategory({ deckId: source.id, name: "ramp" });
    const foreign = await seedCategory({
      deckId: (await seedDeck()).id,
      name: "elsewhere",
    });
    await seedDeckCard({
      deckId: source.id,
      quantity: 1,
      categoryLinks: {
        create: [
          { deckCategoryId: ramp.id, position: 0 },
          { deckCategoryId: foreign.id, position: 1 },
        ],
      },
    });

    const { id } = await duplicateDeck(source.id);

    expect(await storedCopy(id)).toMatchObject({
      categories: [[0, "ramp"]],
      cards: [{ categories: [[0, "ramp", id]] }],
    });
  });

  it("copies uncategorized Cards alongside unused Categories", async () => {
    const user = await signInNewUser();
    const source = await seedDeck({ userId: user.id });
    await seedCategory({ deckId: source.id, name: "ramp" });
    const row = await seedDeckCard({ deckId: source.id, quantity: 1 });

    const { id } = await duplicateDeck(source.id);

    expect(await storedCopy(id)).toMatchObject({
      categories: [[0, "ramp"]],
      cards: [{ cardId: row.cardId, categories: [] }],
    });
  });

  it("copies the Categories of a Deck without Cards", async () => {
    const user = await signInNewUser();
    const source = await seedDeck({ userId: user.id });
    await seedCategory({ deckId: source.id, name: "ramp" });

    const { id } = await duplicateDeck(source.id);

    expect(await storedCopy(id)).toMatchObject({
      categories: [[0, "ramp"]],
      cards: [],
    });
  });
});

describe("duplicating someone else's Deck", () => {
  it.each([Visibility.PUBLIC, Visibility.UNLISTED])(
    "creates a private Fork of a %s Deck for the signed-in user",
    async (visibility) => {
      const source = await seedDeck({ visibility });
      const row = await seedDeckCard({ deckId: source.id, quantity: 1 });
      const user = await signInNewUser();

      const { id } = await duplicateDeck(source.id);

      expect(await storedCopy(id)).toMatchObject({
        userId: user.id,
        forkedFromId: source.id,
        visibility: Visibility.PRIVATE,
        cards: [{ cardId: row.cardId }],
      });
    },
  );

  it("refuses a PRIVATE Deck", async () => {
    const source = await seedDeck({ visibility: Visibility.PRIVATE });
    await signInNewUser();

    await expect(duplicateDeck(source.id)).rejects.toThrow(
      "Not authorized to duplicate this deck",
    );

    expect(await prisma.deck.count()).toBe(1);
    expect(invalidatedTags()).toEqual([]);
  });

  it("refuses a Deck that does not exist", async () => {
    await signInNewUser();

    await expect(duplicateDeck("missing-deck")).rejects.toThrow(
      "Deck not found",
    );

    expect(await prisma.deck.count()).toBe(0);
    expect(invalidatedTags()).toEqual([]);
  });
});
