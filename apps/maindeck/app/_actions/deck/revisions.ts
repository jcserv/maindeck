"use server";

import { requireDeckViewable } from "@maindeck/lib/auth/deck-access";
import { runOwnerDeckMutation } from "@maindeck/lib/deck/mutation/runner";
import {
  listDeckRevisions as listRevisions,
  revertDeckRevision as revertRevision,
  type RevisionView,
} from "@maindeck/lib/deck/revision/service";

export async function listDeckRevisions(
  deckId: string,
): Promise<RevisionView[]> {
  await requireDeckViewable(deckId);

  return listRevisions(deckId);
}

export const revertDeckRevision = runOwnerDeckMutation(
  "deck.revertRevision",
  "none",
  async (
    { deckId, userId },
    revisionId: string,
    deltaKeys?: string[],
  ): Promise<void> => {
    await revertRevision(deckId, userId, revisionId, deltaKeys);
  },
);
