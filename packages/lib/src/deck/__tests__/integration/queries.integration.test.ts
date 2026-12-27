import { prisma } from "@maindeck/db";
import {
  seedDeck,
  seedDeckCard,
  seedUser,
} from "@maindeck/lib/__tests__/integration/fixtures";
import { getSavedDecksForUser } from "@maindeck/lib/deck/engagement/saved-queries";
import {
  getUserPublicDecks,
  getUserUnlistedDecks,
} from "@maindeck/lib/user/queries";
import { describe, expect, it } from "vitest";
import {
  getDecksByUser,
  getDecksByUserWithPreview,
  getPublicDecksWithPreview,
  getRecentPublicDecksForStrip,
} from "../../queries";

describe("a listed Deck's card count", () => {
  it("adds up the mainboard and commander Zones only, in every list", async () => {
    const { id: userId } = await seedUser();
    const publicDeck = await seedDeck({ userId, visibility: "PUBLIC" });
    const unlistedDeck = await seedDeck({ userId, visibility: "UNLISTED" });
    for (const { id: deckId } of [publicDeck, unlistedDeck]) {
      await seedDeckCard({ deckId, zone: "MAINBOARD", quantity: 30 });
      await seedDeckCard({ deckId, zone: "MAINBOARD", quantity: 4 });
      await seedDeckCard({ deckId, zone: "COMMANDER", quantity: 1 });
      await seedDeckCard({ deckId, zone: "SIDEBOARD", quantity: 200 });
      await seedDeckCard({ deckId, zone: "CONSIDERING", quantity: 300 });
      await seedDeckCard({ deckId, zone: "COMPANION", quantity: 400 });
    }
    await prisma.savedDeck.create({ data: { userId, deckId: publicDeck.id } });

    const counts = (decks: { cardCount: number }[]) =>
      decks.map((d) => d.cardCount);
    const explore = await getPublicDecksWithPreview({ page: 1, pageSize: 24 });
    const saved = await getSavedDecksForUser({ userId, page: 1, pageSize: 24 });

    expect({
      own: counts(await getDecksByUser(userId)),
      ownWithPreview: counts(await getDecksByUserWithPreview(userId)),
      explore: counts(explore.decks),
      landingStrip: counts(await getRecentPublicDecksForStrip(10)),
      profile: counts((await getUserPublicDecks(userId, 1)).decks),
      unlisted: counts((await getUserUnlistedDecks(userId, 1)).decks),
      saved: saved.items.map((item) => item.deck?.cardCount),
    }).toEqual({
      own: [35, 35],
      ownWithPreview: [35, 35],
      explore: [35],
      landingStrip: [35],
      profile: [35],
      unlisted: [35],
      saved: [35],
    });
  });
});
