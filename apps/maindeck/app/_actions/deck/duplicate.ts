"use server";

import { requireSession } from "@maindeck/lib/auth/session";
import {
  deckMetaMutationTagsAll,
  forkLineageTag,
  invalidateTags,
} from "@maindeck/lib/deck/cache-tags";
import { getForkAncestorIds } from "@maindeck/lib/deck/fork-queries";
import { duplicateDeck as duplicateDeckForUser } from "@maindeck/lib/deck/service";
import { withActionLogging } from "@maindeck/utils/telemetry";

export const duplicateDeck = withActionLogging(
  "deck.duplicate",
  async function duplicateDeck(deckId: string): Promise<{ id: string }> {
    const session = await requireSession();

    const newDeck = await duplicateDeckForUser(session.userId, deckId);

    invalidateTags(deckMetaMutationTagsAll({ deckId: newDeck.id }));

    // Bump fork-lineage tags on the source deck and each transitive ancestor
    // (cap depth 5) so any "Forks (N)" rails on those ancestors invalidate.
    const ancestorIds = [deckId, ...(await getForkAncestorIds(deckId, 5))];
    invalidateTags(ancestorIds.map((id) => forkLineageTag(id)));

    return { id: newDeck.id };
  },
);
