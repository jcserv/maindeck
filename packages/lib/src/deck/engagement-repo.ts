import "server-only";
import { prisma } from "@maindeck/db";
import type { DbClient } from "@maindeck/lib/db/repo";

export function upsertDeckLike(
  userId: string,
  deckId: string,
  db: DbClient = prisma,
) {
  return db.deckLike.upsert({
    where: { userId_deckId: { userId, deckId } },
    create: { userId, deckId },
    update: {},
  });
}

export function deleteDeckLike(
  userId: string,
  deckId: string,
  db: DbClient = prisma,
) {
  return db.deckLike.deleteMany({ where: { userId, deckId } });
}

export function createSavedDeck(
  userId: string,
  deckId: string,
  db: DbClient = prisma,
) {
  return db.savedDeck.createMany({
    data: [{ userId, deckId }],
    skipDuplicates: true,
  });
}

export function deleteSavedDeck(
  userId: string,
  deckId: string,
  db: DbClient = prisma,
) {
  return db.savedDeck.deleteMany({ where: { userId, deckId } });
}
