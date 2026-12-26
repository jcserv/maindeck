import "server-only";
import { prisma } from "@maindeck/db";
import type { Prisma } from "@maindeck/db/generated/prisma/client";

export function findPreconDecks(externalSource: string, externalIds: string[]) {
  return prisma.deck.findMany({
    where: {
      externalSource,
      externalId: { in: externalIds },
    },
    select: {
      id: true,
      externalId: true,
      name: true,
      externalVersion: true,
      releasedAt: true,
    },
  });
}

export function adoptLegacyPreconDeck(input: {
  id: string;
  externalSource: string;
  legacyExternalId: string;
  externalId: string;
}) {
  return prisma.deck.updateMany({
    where: {
      id: input.id,
      externalSource: input.externalSource,
      externalId: input.legacyExternalId,
    },
    data: { externalId: input.externalId },
  });
}

export function updatePreconDeck(
  deckId: string,
  data: Prisma.DeckUncheckedUpdateInput,
) {
  return prisma.deck.update({ where: { id: deckId }, data });
}

export function upsertPreconDeckRow(
  externalKey: { externalSource: string; externalId: string },
  data: {
    create: Prisma.DeckUncheckedCreateInput;
    update: Prisma.DeckUncheckedUpdateInput;
  },
) {
  return prisma.deck.upsert({
    where: { externalSource_externalId: externalKey },
    create: data.create,
    update: data.update,
  });
}

export function clearPreconDeckVersion(
  externalSource: string,
  externalId: string,
) {
  return prisma.deck.updateMany({
    where: { externalSource, externalId },
    data: { externalVersion: null },
  });
}
