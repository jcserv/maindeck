"use server";

import { requireSession } from "@maindeck/lib/auth/session";
import { withActionLogging } from "@maindeck/utils/telemetry";
import { invalidateTags, savedDecksTag } from "@maindeck/lib/deck/cache-tags";
import {
  saveDeck as saveDeckForUser,
  unsaveDeck as unsaveDeckForUser,
} from "@maindeck/lib/deck/engagement-service";

/**
 * Save a Deck into the visitor's private bookmarks list.
 *
 * Idempotent: the SavedDeck composite PK `[userId, deckId]` collapses repeated
 * saves into a no-op (`skipDuplicates`). Rejects PRIVATE decks the visitor
 * does not own — those are 404s elsewhere in the app and must not become
 * discoverable via the saved list.
 */
export const saveDeck = withActionLogging(
  "deck.save",
  async (deckId: string): Promise<void> => {
    const session = await requireSession();

    await saveDeckForUser(session.userId, deckId);

    invalidateTags([savedDecksTag(session.userId)]);
  },
);

/**
 * Remove a Deck from the visitor's saved list. No-op when the deck wasn't
 * saved — Prisma's `deleteMany` simply matches zero rows.
 */
export const unsaveDeck = withActionLogging(
  "deck.unsave",
  async (deckId: string): Promise<void> => {
    const session = await requireSession();

    await unsaveDeckForUser(session.userId, deckId);

    invalidateTags([savedDecksTag(session.userId)]);
  },
);
