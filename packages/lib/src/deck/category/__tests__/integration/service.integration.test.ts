import { prisma } from "@maindeck/db";
import {
  seedCategory,
  seedDeck,
  seedDeckCard,
} from "@maindeck/lib/__tests__/integration/fixtures";
import { describe, expect, it } from "vitest";
import { deleteDeckCategory } from "../../service";

describe("deleteDeckCategory", () => {
  it.each(["uncategorize", "deleteCards"] as const)(
    "changes updatedAt only on the DeckCards that lose a membership in %s mode",
    async (mode) => {
      const longAgo = new Date("2020-01-01T00:00:00Z");
      const deck = await seedDeck();
      const draw = await seedCategory({ deckId: deck.id, name: "draw" });
      const ramp = await seedCategory({ deckId: deck.id, name: "ramp" });
      const member = await seedDeckCard({
        deckId: deck.id,
        updatedAt: longAgo,
        categoryLinks: {
          create: [
            { deckCategoryId: draw.id, position: 0 },
            { deckCategoryId: ramp.id, position: 1 },
          ],
        },
      });
      const bystander = await seedDeckCard({
        deckId: deck.id,
        updatedAt: longAgo,
        categoryLinks: { create: { deckCategoryId: draw.id, position: 0 } },
      });

      await deleteDeckCategory(deck.id, deck.userId, "ramp", mode);

      const stored = await prisma.deckCard.findMany({
        select: { id: true, updatedAt: true },
      });
      const changed = stored.filter(
        (row) => row.updatedAt.getTime() > longAgo.getTime(),
      );
      expect(stored.map((row) => row.id).sort()).toEqual(
        [member.id, bystander.id].sort(),
      );
      expect(changed.map((row) => row.id)).toEqual([member.id]);
    },
  );
});
