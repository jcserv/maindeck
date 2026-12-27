import { prisma } from "@maindeck/db";
import { DeckKind, Zone } from "@maindeck/db/generated/prisma/enums";
import {
  seedCategory,
  seedDeck,
  seedDeckCard,
  seedPrinting,
} from "@maindeck/lib/__tests__/integration/fixtures";
import { beforeEach, describe, expect, it } from "vitest";
import { setHolding, setWishlist } from "../../inventory";
import { invalidatedTags, signInNewUser } from "./request";

const MISSING_PRINTING_ID = 2_147_483_647;

function seedFoilablePrinting() {
  return seedPrinting({ finishes: ["nonfoil", "foil"] });
}

function storedHoldings() {
  return prisma.holding.findMany({
    orderBy: { isFoil: "asc" },
    select: {
      userId: true,
      printingId: true,
      isFoil: true,
      state: true,
      quantity: true,
    },
  });
}

async function expectNoWrites() {
  expect(await prisma.holding.count()).toBe(0);
  expect(await prisma.deck.count()).toBe(0);
  expect(invalidatedTags()).toEqual([]);
}

describe("setting an owned quantity", () => {
  it("stores one Holding per finish and invalidates only the viewer's Holdings", async () => {
    const user = await signInNewUser();
    const { id: printingId } = await seedFoilablePrinting();
    await prisma.holding.create({
      data: { userId: user.id, printingId, isFoil: true, state: "WISHLIST" },
    });

    await setHolding(printingId, false, 1);
    expect(invalidatedTags()).toEqual([`holdings:user:${user.id}`]);
    await setHolding(printingId, true, 4);

    expect(await storedHoldings()).toEqual([
      {
        userId: user.id,
        printingId,
        isFoil: false,
        state: "OWNED",
        quantity: 1,
      },
      {
        userId: user.id,
        printingId,
        isFoil: true,
        state: "OWNED",
        quantity: 4,
      },
    ]);
  });

  it("removes only that finish's Holding at zero, and can be repeated", async () => {
    const user = await signInNewUser();
    const { id: printingId } = await seedFoilablePrinting();
    await prisma.holding.createMany({
      data: [
        { userId: user.id, printingId, isFoil: false },
        { userId: user.id, printingId, isFoil: true },
      ],
    });

    await setHolding(printingId, false, 0);
    await setHolding(printingId, false, 0);

    expect(await storedHoldings()).toMatchObject([{ isFoil: true }]);
    expect(invalidatedTags()).toEqual([
      `holdings:user:${user.id}`,
      `holdings:user:${user.id}`,
    ]);
  });

  it("rejects a negative quantity", async () => {
    await signInNewUser();
    const printing = await seedFoilablePrinting();

    await expect(setHolding(printing.id, false, -1)).rejects.toThrow();

    await expectNoWrites();
  });

  it("sends a signed-out visitor to sign in", async () => {
    const printing = await seedFoilablePrinting();

    await expect(setHolding(printing.id, false, 1)).rejects.toThrow(
      "NEXT_REDIRECT:/sign-in",
    );

    await expectNoWrites();
  });
});

describe.each([
  {
    action: "setting an owned quantity",
    act: (printingId: number, isFoil: boolean) =>
      setHolding(printingId, isFoil, 1),
  },
  {
    action: "adding to the Wishlist",
    act: (printingId: number, isFoil: boolean) =>
      setWishlist(printingId, isFoil, true),
  },
])("$action", ({ act }) => {
  beforeEach(async () => {
    await signInNewUser();
  });

  it("rejects a Printing that does not exist", async () => {
    await expect(act(MISSING_PRINTING_ID, false)).rejects.toThrow(
      "Printing not found",
    );

    await expectNoWrites();
  });

  it("rejects foil for a Printing without a foil finish", async () => {
    const printing = await seedPrinting({ finishes: ["nonfoil"] });

    await expect(act(printing.id, true)).rejects.toThrow(
      "This printing is not available in foil",
    );

    await expectNoWrites();
  });
});

describe("the Wishlist", () => {
  let userId: string;
  let printing: Awaited<ReturnType<typeof seedPrinting>>;

  beforeEach(async () => {
    userId = (await signInNewUser()).id;
    printing = await seedFoilablePrinting();
  });

  function seedWishlist() {
    return seedDeck({ userId, kind: DeckKind.WISHLIST });
  }

  async function storedWishlist() {
    const deck = await prisma.deck.findFirstOrThrow({
      where: { userId, kind: DeckKind.WISHLIST },
      include: {
        categories: { orderBy: { sortOrder: "asc" } },
        cards: {
          orderBy: { isFoil: "asc" },
          include: { categoryLinks: { include: { deckCategory: true } } },
        },
      },
    });
    return {
      id: deck.id,
      categories: deck.categories.map(({ name, sortOrder }) => [
        sortOrder,
        name,
      ]),
      cards: deck.cards.map((card) => ({
        cardId: card.cardId,
        printingId: card.printingId,
        isFoil: card.isFoil,
        zone: card.zone,
        quantity: card.quantity,
        categories: card.categoryLinks.map((link) => [
          link.position,
          link.deckCategory.name,
        ]),
      })),
    };
  }

  it("gains one uncategorized copy pinned to the Printing and finish", async () => {
    await setWishlist(printing.id, false, true);

    const wishlist = await storedWishlist();
    expect(wishlist).toMatchObject({
      categories: [],
      cards: [
        {
          cardId: printing.cardId,
          printingId: printing.id,
          isFoil: false,
          zone: Zone.MAINBOARD,
          quantity: 1,
          categories: [],
        },
      ],
    });
    expect(invalidatedTags()).toEqual([
      `deck:${wishlist.id}`,
      `holdings:user:${userId}`,
    ]);
  });

  it("does not gain a second copy of the same Printing and finish", async () => {
    await setWishlist(printing.id, false, true);
    await setWishlist(printing.id, false, true);

    expect((await storedWishlist()).cards).toMatchObject([{ quantity: 1 }]);
  });

  it("files the Card under a Category named after the Deck it came from", async () => {
    const source = await seedDeck({ userId, name: "Krenko Goblins" });

    await setWishlist(printing.id, false, true, source.id);

    expect(await storedWishlist()).toMatchObject({
      categories: [[0, "krenko goblins"]],
      cards: [{ categories: [[0, "krenko goblins"]] }],
    });
  });

  it("puts a new Category after the existing ones", async () => {
    const wishlist = await seedWishlist();
    await seedCategory({ deckId: wishlist.id, name: "last", sortOrder: 3 });
    await seedCategory({ deckId: wishlist.id, name: "first", sortOrder: 1 });
    const source = await seedDeck({ userId, name: "Krenko Goblins" });

    await setWishlist(printing.id, false, true, source.id);

    expect((await storedWishlist()).categories).toEqual([
      [1, "first"],
      [3, "last"],
      [4, "krenko goblins"],
    ]);
  });

  it("shortens a long Deck name to the 50 characters a Category allows", async () => {
    const source = await seedDeck({ userId, name: "x".repeat(100) });

    await setWishlist(printing.id, false, true, source.id);

    expect((await storedWishlist()).categories).toEqual([
      [0, "x".repeat(50)],
    ]);
  });

  it.each([
    {
      name: "has a blank name",
      sourceId: async () => (await seedDeck({ userId, name: "   " })).id,
    },
    {
      name: "is the Wishlist itself",
      sourceId: async () => (await seedWishlist()).id,
    },
    { name: "no longer exists", sourceId: async () => "deck-gone" },
    {
      name: "belongs to someone else",
      sourceId: async () => (await seedDeck({ name: "Not Yours" })).id,
    },
  ])(
    "leaves the Card uncategorized when the source Deck $name",
    async ({ sourceId }) => {
      await setWishlist(printing.id, false, true, await sourceId());

      expect(await storedWishlist()).toMatchObject({
        categories: [],
        cards: [{ printingId: printing.id, categories: [] }],
      });
    },
  );

  it("loses only the copy with the same Printing and finish", async () => {
    const wishlist = await seedWishlist();
    const pin = {
      deckId: wishlist.id,
      cardId: printing.cardId,
      printingId: printing.id,
      quantity: 1,
    };
    await seedDeckCard({ ...pin, isFoil: false });
    await seedDeckCard({ ...pin, isFoil: true });

    await setWishlist(printing.id, false, false);

    expect((await storedWishlist()).cards).toMatchObject([{ isFoil: true }]);
    expect(invalidatedTags()).toEqual([
      `deck:${wishlist.id}`,
      `holdings:user:${userId}`,
    ]);
  });
});
