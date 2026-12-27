"use server";

import { runOwnerDeckMutation } from "@maindeck/lib/deck/mutation/runner";
import {
  isPrintingHeuristic,
  type PrintingHeuristic,
} from "@maindeck/lib/card/printing-heuristics";
import {
  reselectDeckPrintings,
  type BulkReselectPrintingsResult,
} from "@maindeck/lib/deck/card/service";

/**
 * Bulk-reselects the pinned printing of every card in a deck according to a
 * heuristic ("cheapest", "most-expensive", "no-universes-beyond"). Cards with
 * no printing matching the heuristic are left untouched. Foil pins are cleared
 * only when the newly chosen printing has no foil finish.
 */
export const bulkReselectPrintings = runOwnerDeckMutation(
  "deck.bulkReselectPrintings",
  "category",
  async (
    { deckId },
    heuristic: PrintingHeuristic,
  ): Promise<BulkReselectPrintingsResult> => {
    if (!isPrintingHeuristic(heuristic)) {
      throw new Error(`Unknown printing heuristic: ${heuristic}`);
    }

    return reselectDeckPrintings(deckId, heuristic);
  },
);
