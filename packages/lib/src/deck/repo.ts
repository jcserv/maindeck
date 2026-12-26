import "server-only";
import { prisma } from "@maindeck/db";
import type { Prisma } from "@maindeck/db/generated/prisma/client";
import type { DbClient } from "@maindeck/lib/db/repo";

export function createDeck(
  data: Prisma.DeckUncheckedCreateInput,
  db: DbClient = prisma,
) {
  return db.deck.create({ data });
}

export function createDeckReturningId(
  data: Prisma.DeckUncheckedCreateInput,
  db: DbClient = prisma,
) {
  return db.deck.create({ data, select: { id: true } });
}

export function updateDeck(
  deckId: string,
  data: Prisma.DeckUncheckedUpdateInput,
  db: DbClient = prisma,
) {
  return db.deck.update({ where: { id: deckId }, data });
}

export function deleteDeck(deckId: string, db: DbClient = prisma) {
  return db.deck.delete({ where: { id: deckId } });
}

export function deleteDeckReturningKind(deckId: string, db: DbClient = prisma) {
  return db.deck.delete({ where: { id: deckId }, select: { kind: true } });
}

export function findDeckOwner(deckId: string, db: DbClient = prisma) {
  return db.deck.findUnique({
    where: { id: deckId },
    select: { userId: true },
  });
}

export function findDeckVisibility(deckId: string, db: DbClient = prisma) {
  return db.deck.findUnique({
    where: { id: deckId },
    select: { visibility: true },
  });
}

export function findDeckOwnerAndVisibility(
  deckId: string,
  db: DbClient = prisma,
) {
  return db.deck.findUnique({
    where: { id: deckId },
    select: { userId: true, visibility: true },
  });
}

export function findDeckCollaborationSettings(
  deckId: string,
  db: DbClient = prisma,
) {
  return db.deck.findUnique({
    where: { id: deckId },
    select: { userId: true, collaborationEnabled: true },
  });
}

export function findDeckForCollaboratePage(
  deckId: string,
  db: DbClient = prisma,
) {
  return db.deck.findUnique({
    where: { id: deckId },
    select: {
      id: true,
      name: true,
      userId: true,
      collaborationEnabled: true,
    },
  });
}

export function findDeckForHistoryPage(deckId: string, db: DbClient = prisma) {
  return db.deck.findUnique({
    where: { id: deckId },
    select: { id: true, name: true, userId: true, visibility: true },
  });
}

export function findDeckFormatOrThrow(deckId: string, db: DbClient = prisma) {
  return db.deck.findUniqueOrThrow({
    where: { id: deckId },
    select: { format: true },
  });
}

export function findOwnedDeckName(
  deckId: string,
  userId: string,
  db: DbClient = prisma,
) {
  return db.deck.findFirst({
    where: { id: deckId, userId },
    select: { name: true },
  });
}

export function findWishlistDeck(userId: string, db: DbClient = prisma) {
  return db.deck.findFirst({
    where: { userId, kind: "WISHLIST" },
    select: { id: true },
  });
}

export function findDeckForDuplicate(deckId: string, db: DbClient = prisma) {
  return db.deck.findUnique({
    where: { id: deckId },
    select: {
      userId: true,
      kind: true,
      name: true,
      description: true,
      format: true,
      visibility: true,
      cards: {
        select: {
          cardId: true,
          quantity: true,
          zone: true,
          isFoil: true,
          printingId: true,
          categoryLinks: {
            select: {
              position: true,
              deckCategory: { select: { name: true } },
            },
          },
        },
      },
      categories: {
        select: {
          name: true,
          sortOrder: true,
        },
        orderBy: { sortOrder: "asc" },
      },
    },
  });
}

export function findPackageWithCards(packageId: string, db: DbClient = prisma) {
  return db.deck.findUnique({
    where: { id: packageId },
    select: {
      userId: true,
      kind: true,
      visibility: true,
      categories: { orderBy: { sortOrder: "asc" }, select: { name: true } },
      cards: {
        orderBy: { createdAt: "asc" },
        select: {
          cardId: true,
          zone: true,
          quantity: true,
          printingId: true,
          isFoil: true,
          card: { select: { name: true, typeLine: true } },
          categoryLinks: {
            orderBy: { position: "asc" },
            select: { deckCategory: { select: { name: true } } },
          },
        },
      },
    },
  });
}

export function findDeckForSnapshot(deckId: string, db: DbClient = prisma) {
  return db.deck.findUnique({
    where: { id: deckId },
    select: {
      id: true,
      format: true,
      cards: {
        // Deterministic row order so merge-target selection and revision
        // deltas don't depend on Postgres heap order.
        orderBy: { id: "asc" },
        select: {
          id: true,
          cardId: true,
          quantity: true,
          zone: true,
          printingId: true,
          isFoil: true,
          categoryLinks: {
            select: { deckCategory: { select: { name: true } } },
            orderBy: { position: "asc" },
          },
          card: {
            select: {
              name: true,
              typeLine: true,
              colorIdentity: true,
              legalities: true,
            },
          },
        },
      },
      categories: { select: { name: true } },
    },
  });
}

export function acquireDeckAdvisoryLock(deckId: string, db: DbClient) {
  return db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${deckId}))`;
}
