import { prisma } from "@maindeck/db";
import type { Prisma } from "@maindeck/db/generated/prisma/client";

let sequence = 0;

export function seedUser(data: Partial<Prisma.UserUncheckedCreateInput> = {}) {
  const n = ++sequence;
  return prisma.user.create({
    data: {
      email: `user-${n}@example.test`,
      name: `User ${n}`,
      username: `user-${n}`,
      dateOfBirth: new Date("1990-01-01"),
      ...data,
    },
  });
}

export async function seedDeck(
  data: Partial<Prisma.DeckUncheckedCreateInput> = {},
) {
  const userId = data.userId ?? (await seedUser()).id;
  return prisma.deck.create({
    data: { name: `Deck ${++sequence}`, ...data, userId },
  });
}

export function seedCard(data: Partial<Prisma.CardUncheckedCreateInput> = {}) {
  return prisma.card.create({
    data: { name: `Card ${++sequence}`, mainType: "Creature", ...data },
  });
}

export async function seedPrinting(
  data: Partial<Prisma.PrintingUncheckedCreateInput> = {},
) {
  const n = ++sequence;
  const cardId = data.cardId ?? (await seedCard()).id;
  return prisma.printing.create({
    data: {
      scryfallId: `scryfall-${n}`,
      setCode: "tst",
      setName: "Test Set",
      collectorNumber: String(n),
      imageUri: `https://cards.example.test/${n}.jpg`,
      ...data,
      cardId,
    },
  });
}

export async function seedDeckCard(
  data: Partial<Prisma.DeckCardUncheckedCreateInput> & { deckId: string },
) {
  const cardId = data.cardId ?? (await seedCard()).id;
  return prisma.deckCard.create({ data: { ...data, cardId } });
}

export function seedCategory(
  data: Prisma.DeckCategoryUncheckedCreateInput,
) {
  return prisma.deckCategory.create({ data });
}
