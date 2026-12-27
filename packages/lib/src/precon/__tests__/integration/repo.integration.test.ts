import { prisma } from "@maindeck/db";
import {
  seedDeck,
  seedUser,
} from "@maindeck/lib/__tests__/integration/fixtures";
import { describe, expect, it } from "vitest";
import { adoptLegacyPreconDeck, upsertPreconDeckRow } from "../../repo";

const EXTERNAL_KEY = { externalSource: "mtgjson", externalId: "DeckOne_TST" };

describe("precon Decks", () => {
  it("are updated in place after a legacy external id is adopted", async () => {
    const legacy = await seedDeck({
      name: "Deck One",
      externalSource: "mtgjson",
      externalId: "TST",
    });
    const adoption = {
      id: legacy.id,
      externalSource: "mtgjson",
      legacyExternalId: "TST",
      externalId: EXTERNAL_KEY.externalId,
    };

    const adopted = await adoptLegacyPreconDeck(adoption);
    const adoptedAgain = await adoptLegacyPreconDeck(adoption);
    await upsertPreconDeckRow(EXTERNAL_KEY, {
      create: { userId: legacy.userId, name: "Second copy", ...EXTERNAL_KEY },
      update: { name: "Deck One (2026)" },
    });

    expect([adopted.count, adoptedAgain.count]).toEqual([1, 0]);
    expect(
      await prisma.deck.findMany({
        select: { id: true, name: true, externalId: true },
      }),
    ).toEqual([
      {
        id: legacy.id,
        name: "Deck One (2026)",
        externalId: EXTERNAL_KEY.externalId,
      },
    ]);
  });

  it("are keyed by source as well as external id", async () => {
    const user = await seedUser();
    await seedDeck({ externalSource: "other", externalId: "DeckOne_TST" });

    await upsertPreconDeckRow(EXTERNAL_KEY, {
      create: { userId: user.id, name: "Deck One", ...EXTERNAL_KEY },
      update: { name: "Overwritten" },
    });

    expect(
      await prisma.deck.findMany({
        where: EXTERNAL_KEY,
        select: { name: true },
      }),
    ).toEqual([{ name: "Deck One" }]);
    expect(await prisma.deck.count()).toBe(2);
  });
});
