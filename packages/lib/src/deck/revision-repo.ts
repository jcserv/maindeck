import "server-only";
import { prisma } from "@maindeck/db";
import type { Prisma } from "@maindeck/db/generated/prisma/client";
import type { DbClient } from "@maindeck/lib/db/repo";

export function findRevisionsForDeck(deckId: string, db: DbClient = prisma) {
  return db.deckRevision.findMany({
    where: { deckId },
    orderBy: { updatedAt: "desc" },
    select: { id: true, createdAt: true, updatedAt: true, changes: true },
  });
}

export function findRevisionChanges(revisionId: string, db: DbClient = prisma) {
  return db.deckRevision.findUnique({
    where: { id: revisionId },
    select: { deckId: true, changes: true },
  });
}

export function findLatestRevision(
  deckId: string,
  userId: string,
  db: DbClient = prisma,
) {
  return db.deckRevision.findFirst({
    where: { deckId, userId },
    orderBy: { updatedAt: "desc" },
    select: { id: true, updatedAt: true, changes: true },
  });
}

export function createRevision(
  data: { deckId: string; userId: string; changes: Prisma.InputJsonValue },
  db: DbClient = prisma,
) {
  return db.deckRevision.create({ data });
}

export function updateRevisionChanges(
  revisionId: string,
  changes: Prisma.InputJsonValue,
  db: DbClient = prisma,
) {
  return db.deckRevision.update({
    where: { id: revisionId },
    data: { changes },
  });
}

export function deleteRevision(revisionId: string, db: DbClient = prisma) {
  return db.deckRevision.delete({ where: { id: revisionId } });
}
