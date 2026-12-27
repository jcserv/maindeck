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

/**
 * Whether the given user has liked the given deck.
 *
 * Per-viewer signal, never cached. The deck page calls this alongside
 * the cached `getDeckById` so the like button renders with the right
 * pressed state. Returns false when no userId is provided so callers
 * can pass `session?.userId` without branching.
 */
export async function hasViewerLikedDeck(
  deckId: string,
  userId: string | undefined,
  db: DbClient = prisma,
): Promise<boolean> {
  if (!userId) return false;
  const row = await db.deckLike.findUnique({
    where: { userId_deckId: { userId, deckId } },
    select: { userId: true },
  });
  return row !== null;
}
