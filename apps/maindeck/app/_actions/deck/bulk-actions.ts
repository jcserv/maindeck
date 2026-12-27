"use server";

import { normalizeCategory } from "@maindeck/lib/deck/constants";
import { runOwnerDeckMutation } from "@maindeck/lib/deck/mutation/runner";
import { applyBulkCardAction as applyBulkAction } from "@maindeck/lib/deck/card/service";
import {
  type BulkCardAction,
  type BulkSelectionTarget,
} from "@maindeck/lib/deck/card/bulk-actions";

function normalizeAction(action: BulkCardAction): BulkCardAction {
  switch (action.kind) {
    case "setPrimaryCategory":
      return {
        ...action,
        category:
          action.category === null ? null : normalizeCategory(action.category),
      };
    case "addCategory":
    case "removeCategory":
      return { ...action, category: normalizeCategory(action.category) };
    default:
      return action;
  }
}

export const applyBulkCardAction = runOwnerDeckMutation(
  "deck.applyBulkCardAction",
  "none",
  async (
    { deckId, userId },
    targets: BulkSelectionTarget[],
    rawAction: BulkCardAction,
  ): Promise<void> => {
    const action = normalizeAction(rawAction);
    await applyBulkAction(deckId, userId, targets, action);
  },
);
