import "server-only";
import { prisma } from "@maindeck/db";
import { Prisma } from "@maindeck/db/generated/prisma/client";
import type { DbClient } from "@maindeck/lib/db/repo";

const COMPARABLE_CARD_SELECT = {
  id: true,
  name: true,
  mainType: true,
  typeLine: true,
  oracleText: true,
  manaCost: true,
  cmc: true,
  colors: true,
} satisfies Prisma.CardSelect;

export function findPrintingFinishes(printingId: number, db: DbClient = prisma) {
  return db.printing.findUnique({
    where: { id: printingId },
    select: { finishes: true },
  });
}

export function findPrintingCardId(printingId: number, db: DbClient = prisma) {
  return db.printing.findUnique({
    where: { id: printingId },
    select: { cardId: true },
  });
}

export function findPrintingCardAndFinishes(
  printingId: number,
  db: DbClient = prisma,
) {
  return db.printing.findUnique({
    where: { id: printingId },
    select: { cardId: true, finishes: true },
  });
}

export function findPrintingsByCollectorLookups(
  lookups: { cardId: number; setCode: string; collectorNumber: string }[],
  db: DbClient = prisma,
) {
  return db.printing.findMany({
    where: { OR: lookups },
    select: {
      id: true,
      cardId: true,
      setCode: true,
      collectorNumber: true,
      finishes: true,
    },
  });
}

type FirstPrintingRow = {
  cardId: number;
  id: number;
  imageUri: string;
  backImageUri: string | null;
  priceUsd: number | null;
  priceUsdFoil: number | null;
};

export function findFirstPrintingRows(cardIds: number[], db: DbClient = prisma) {
  return db.$queryRaw<FirstPrintingRow[]>(Prisma.sql`
    SELECT DISTINCT ON (card_id)
      card_id AS "cardId",
      id,
      image_uri AS "imageUri",
      back_image_uri AS "backImageUri",
      price_usd::float8 AS "priceUsd",
      price_usd_foil::float8 AS "priceUsdFoil"
    FROM printing
    WHERE card_id = ANY(${cardIds}::int[])
    ORDER BY card_id, id
  `);
}

export function findCardsByNamesInsensitive(
  names: string[],
  db: DbClient = prisma,
) {
  return db.card.findMany({
    where: { name: { in: names, mode: "insensitive" } },
    select: { id: true, name: true },
  });
}

export function findCardsByNamePrefix(
  prefix: string,
  take: number,
  db: DbClient = prisma,
) {
  return db.card.findMany({
    where: {
      name: {
        startsWith: prefix,
        mode: "insensitive",
      },
    },
    select: { id: true, name: true },
    take,
  });
}

export function findCardLegalityMeta(cardIds: number[], db: DbClient = prisma) {
  return db.card.findMany({
    where: { id: { in: cardIds } },
    select: {
      id: true,
      name: true,
      typeLine: true,
      colorIdentity: true,
      legalities: true,
    },
  });
}

export function findComparableCardsByNames(
  names: string[],
  db: DbClient = prisma,
) {
  return db.card.findMany({
    where: { name: { in: names } },
    select: COMPARABLE_CARD_SELECT,
  });
}

export function findComparableCardsByIds(
  cardIds: number[],
  db: DbClient = prisma,
) {
  return db.card.findMany({
    where: { id: { in: cardIds } },
    select: COMPARABLE_CARD_SELECT,
  });
}
