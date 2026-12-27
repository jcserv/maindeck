import { prisma } from "@maindeck/db";
import {
  seedDeck,
  seedUser,
} from "@maindeck/lib/__tests__/integration/fixtures";
import { describe, expect, it } from "vitest";
import { createSavedDeck, upsertDeckLike } from "../../repo";

describe("liking and saving a Deck", () => {
  it("count once per user and keep their original date when repeated", async () => {
    const user = await seedUser();
    const deck = await seedDeck();
    const row = {
      userId: user.id,
      deckId: deck.id,
      createdAt: new Date("2026-01-01"),
    };
    await prisma.deckLike.create({ data: row });
    await prisma.savedDeck.create({ data: row });

    await upsertDeckLike(user.id, deck.id);
    await createSavedDeck(user.id, deck.id);

    expect(await prisma.deckLike.findMany()).toEqual([row]);
    expect(await prisma.savedDeck.findMany()).toEqual([row]);
  });
});
