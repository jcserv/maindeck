import "server-only";
import { prisma } from "@maindeck/db";
import { Zone, type Prisma } from "@maindeck/db/generated/prisma/client";
import type { DbClient } from "@maindeck/lib/db/repo";

export function findDeckCardOwnership(
  deckCardId: string,
  db: DbClient = prisma,
) {
  return db.deckCard.findUnique({
    where: { id: deckCardId },
    select: { deckId: true, cardId: true },
  });
}

export function findDeckCardZone(deckCardId: string, db: DbClient = prisma) {
  return db.deckCard.findUnique({
    where: { id: deckCardId },
    select: { id: true, deckId: true, zone: true },
  });
}

export function findDeckCardWithCategories(
  deckCardId: string,
  db: DbClient = prisma,
) {
  return db.deckCard.findUnique({
    where: { id: deckCardId },
    select: {
      id: true,
      deckId: true,
      zone: true,
      categoryLinks: {
        select: { deckCategory: { select: { name: true } } },
        orderBy: { position: "asc" },
      },
    },
  });
}

export function findDeckCardQuantities(deckId: string, db: DbClient = prisma) {
  return db.deckCard.findMany({
    where: { deckId },
    select: {
      id: true,
      cardId: true,
      zone: true,
      quantity: true,
    },
  });
}

export function findDeckCardsForReplace(deckId: string, db: DbClient = prisma) {
  return db.deckCard.findMany({
    where: { deckId },
    select: {
      id: true,
      cardId: true,
      zone: true,
      quantity: true,
      categoryLinks: { take: 1, select: { deckCardId: true } },
    },
  });
}

export function findDeckCardsByIdsWithCategories(
  deckId: string,
  ids: string[],
  db: DbClient = prisma,
) {
  return db.deckCard.findMany({
    where: { deckId, id: { in: ids } },
    select: {
      id: true,
      zone: true,
      categoryLinks: {
        select: { deckCategory: { select: { name: true } } },
        orderBy: { position: "asc" },
      },
    },
  });
}

export function findCategoryMemberCards(
  deckId: string,
  categoryName: string,
  db: DbClient = prisma,
) {
  return db.deckCard.findMany({
    where: {
      deckId,
      zone: Zone.MAINBOARD,
      categoryLinks: { some: { deckCategory: { name: categoryName } } },
    },
    select: {
      id: true,
      categoryLinks: {
        select: { deckCategory: { select: { name: true } } },
        orderBy: { position: "asc" },
      },
    },
  });
}

export function findMainboardCardsForAutogen(
  deckId: string,
  db: DbClient = prisma,
) {
  return db.deckCard.findMany({
    where: { deckId, zone: Zone.MAINBOARD },
    select: {
      id: true,
      card: {
        select: {
          mainType: true,
          oracleText: true,
          keywords: true,
        },
      },
    },
  });
}

export function findDeckColorIdentityRows(
  deckId: string,
  db: DbClient = prisma,
) {
  return db.deckCard.findMany({
    where: { deckId, zone: { in: [Zone.MAINBOARD, Zone.COMMANDER] } },
    select: { card: { select: { colorIdentity: true } } },
  });
}

export async function countDeckCardsByDeckId(
  deckIds: string[],
  db: DbClient = prisma,
): Promise<Map<string, number>> {
  if (deckIds.length === 0) return new Map();
  const rows = await db.deckCard.groupBy({
    by: ["deckId"],
    where: {
      deckId: { in: deckIds },
      zone: { in: [Zone.MAINBOARD, Zone.COMMANDER] },
    },
    _sum: { quantity: true },
  });
  return new Map(rows.map((r) => [r.deckId, r._sum.quantity ?? 0]));
}

export function findDistinctDeckCardIds(deckId: string, db: DbClient = prisma) {
  return db.deckCard.findMany({
    where: { deckId },
    select: { cardId: true },
    distinct: ["cardId"],
  });
}

export function findDeckCardsWithPrintings(
  deckId: string,
  db: DbClient = prisma,
) {
  return db.deckCard.findMany({
    where: { deckId },
    select: {
      id: true,
      printingId: true,
      isFoil: true,
      card: {
        select: {
          printings: {
            orderBy: { id: "asc" },
            select: {
              id: true,
              setCode: true,
              finishes: true,
              priceUsd: true,
              priceUsdFoil: true,
            },
          },
        },
      },
    },
  });
}

export function findDeckCardTuples(deckId: string, db: DbClient = prisma) {
  return db.deckCard.findMany({
    where: { deckId },
    select: {
      id: true,
      cardId: true,
      zone: true,
      printingId: true,
      isFoil: true,
    },
  });
}

export function findPinnedDeckCard(
  where: {
    deckId: string;
    cardId: number;
    printingId: number;
    isFoil: boolean;
  },
  db: DbClient = prisma,
) {
  return db.deckCard.findFirst({ where, select: { id: true } });
}

export function createDeckCard(
  data: Prisma.DeckCardUncheckedCreateInput,
  db: DbClient = prisma,
) {
  return db.deckCard.create({ data });
}

export function createDeckCardReturningId(
  data: Prisma.DeckCardUncheckedCreateInput,
  db: DbClient = prisma,
) {
  return db.deckCard.create({ data, select: { id: true } });
}

export function createDeckCards(
  data: Prisma.DeckCardCreateManyInput[],
  db: DbClient = prisma,
) {
  return db.deckCard.createMany({ data });
}

export function updateDeckCard(
  deckCardId: string,
  data: Prisma.XOR<
    Prisma.DeckCardUpdateInput,
    Prisma.DeckCardUncheckedUpdateInput
  >,
  db: DbClient = prisma,
) {
  return db.deckCard.update({ where: { id: deckCardId }, data });
}

export function touchCategoryMemberCards(
  categoryId: string,
  db: DbClient = prisma,
) {
  return db.deckCard.updateMany({
    where: { categoryLinks: { some: { deckCategoryId: categoryId } } },
    data: { updatedAt: new Date() },
  });
}

export function updateDeckCardPrintings(
  updates: readonly { id: string; printingId: number; isFoil: boolean }[],
) {
  return prisma.$transaction(
    updates.map((u) =>
      prisma.deckCard.update({
        where: { id: u.id },
        data: { printingId: u.printingId, isFoil: u.isFoil },
      }),
    ),
  );
}

export function deleteDeckCard(deckCardId: string, db: DbClient = prisma) {
  return db.deckCard.delete({ where: { id: deckCardId } });
}

export function deletePinnedDeckCards(
  where: {
    deckId: string;
    cardId: number;
    printingId: number;
    isFoil: boolean;
  },
  db: DbClient = prisma,
) {
  return db.deckCard.deleteMany({ where });
}
