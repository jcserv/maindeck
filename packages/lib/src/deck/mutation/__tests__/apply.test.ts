import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ updateTag: vi.fn() }));
vi.mock("@maindeck/db", () => ({
  prisma: {
    deck: { findUnique: vi.fn() },
    card: { findMany: vi.fn() },
    deckCard: {
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    deckCategory: { findMany: vi.fn() },
    deckCardCategory: {
      deleteMany: vi.fn(),
      createMany: vi.fn(),
    },
    deckRevision: {
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    $transaction: vi.fn(),
  },
}));

import { prisma } from "@maindeck/db";
import { Format, Zone } from "@maindeck/db/generated/prisma/enums";
import { applyChanges } from "../apply";

const mockDeckFindUnique = vi.mocked(prisma.deck.findUnique);
const mockCardFindMany = vi.mocked(prisma.card.findMany);
const mockDeckCardFindFirst = vi.mocked(prisma.deckCard.findFirst);
const mockDeckCardCreate = vi.mocked(prisma.deckCard.create);
const mockDeckCardUpdate = vi.mocked(prisma.deckCard.update);
const mockDeckCardDelete = vi.mocked(prisma.deckCard.delete);
const mockCategoryFindMany = vi.mocked(prisma.deckCategory.findMany);
const mockLinkDeleteMany = vi.mocked(prisma.deckCardCategory.deleteMany);
const mockLinkCreateMany = vi.mocked(prisma.deckCardCategory.createMany);
const mockRevisionFindFirst = vi.mocked(prisma.deckRevision.findFirst);
const mockRevisionCreate = vi.mocked(prisma.deckRevision.create);
const mockTransaction = vi.mocked(prisma.$transaction);

const USER = "user-1";
const DECK = "deck-1";

function txPassthrough() {
  mockTransaction.mockImplementation(async (fn: unknown) => {
    if (typeof fn === "function") {
      const tx = {
        deckCard: {
          findFirst: mockDeckCardFindFirst,
          create: mockDeckCardCreate,
          update: mockDeckCardUpdate,
          delete: mockDeckCardDelete,
        },
        deckCategory: { findMany: mockCategoryFindMany },
        deckCardCategory: {
          deleteMany: mockLinkDeleteMany,
          createMany: mockLinkCreateMany,
        },
        deckRevision: {
          findFirst: mockRevisionFindFirst,
          create: mockRevisionCreate,
          update: vi.mocked(prisma.deckRevision.update),
          delete: vi.mocked(prisma.deckRevision.delete),
        },
      };
      return fn(tx);
    }
  });
}

function commanderDeck(
  cards: Array<{
    id: string;
    cardId: number;
    name: string;
    quantity: number;
    zone?: Zone;
    typeLine?: string | null;
    categories?: string[];
  }>,
  categoryNames: string[] = [],
) {
  mockDeckFindUnique.mockResolvedValue({
    id: DECK,
    format: Format.COMMANDER,
    cards: cards.map((c) => ({
      id: c.id,
      cardId: c.cardId,
      quantity: c.quantity,
      zone: c.zone ?? Zone.MAINBOARD,
      categoryLinks: (c.categories ?? []).map((name) => ({
        deckCategory: { name },
      })),
      printingId: null,
      isFoil: false,
      card: {
        name: c.name,
        typeLine: c.typeLine ?? "Creature — Human",
        colorIdentity: [],
        legalities: { commander: "legal" },
      },
    })),
    categories: categoryNames.map((name) => ({ name })),
  } as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockDeckCardFindFirst.mockResolvedValue(null);
  mockDeckCardCreate.mockResolvedValue({ id: "dc-new" } as never);
  mockDeckCardUpdate.mockResolvedValue({} as never);
  mockDeckCardDelete.mockResolvedValue({} as never);
  mockCategoryFindMany.mockResolvedValue([] as never);
  mockLinkDeleteMany.mockResolvedValue({ count: 0 } as never);
  mockLinkCreateMany.mockResolvedValue({ count: 0 } as never);
  mockRevisionFindFirst.mockResolvedValue(null);
  mockRevisionCreate.mockResolvedValue({} as never);
  mockCardFindMany.mockResolvedValue([] as never);
  txPassthrough();
});

describe("applyChanges — basic ops", () => {
  it("move that only changes memberships replaces the link rows, not the deckCard", async () => {
    commanderDeck(
      [
        {
          id: "dc-1",
          cardId: 1,
          name: "Sol Ring",
          quantity: 1,
          zone: Zone.MAINBOARD,
          typeLine: "Artifact",
          categories: ["Rocks"],
        },
      ],
      ["Ramp", "Rocks"],
    );
    mockCategoryFindMany.mockResolvedValue([
      { id: "cat-ramp", name: "Ramp" },
    ] as never);

    await applyChanges(DECK, USER, [
      { op: "move", deckCardId: "dc-1", zone: Zone.MAINBOARD, categories: ["Ramp"] },
    ]);

    // Category-only edit still touches the row so @updatedAt reflects it.
    expect(mockDeckCardUpdate).toHaveBeenCalledWith({
      where: { id: "dc-1" },
      data: {},
    });
    expect(mockLinkDeleteMany).toHaveBeenCalledWith({
      where: { deckCardId: "dc-1" },
    });
    expect(mockLinkCreateMany).toHaveBeenCalledWith({
      data: [{ deckCardId: "dc-1", deckCategoryId: "cat-ramp", position: 0 }],
    });
    // Recategorization is recorded as a zero-delta revision entry.
    expect(mockRevisionCreate).toHaveBeenCalledWith({
      data: {
        deckId: DECK,
        userId: USER,
        changes: [
          {
            cardId: 1,
            cardName: "Sol Ring",
            zone: Zone.MAINBOARD,
            categories: ["Ramp"],
            previousCategories: ["Rocks"],
            delta: 0,
          },
        ],
      },
    });
  });
});
