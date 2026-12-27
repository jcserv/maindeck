"use server";

import { updateDeckCardPrinting } from "@maindeck/lib/deck/card/service";
import { runOwnerDeckMutation } from "@maindeck/lib/deck/mutation/runner";

/**
 * Updates the printing and/or foil selection for a single DeckCard row.
 * `printingId=null` clears the printing selection.
 */
export const updateCardPrinting = runOwnerDeckMutation(
  "deck.updateCardPrinting",
  "category",
  async (
    { deckId },
    deckCardId: string,
    printingId: number | null,
    isFoil: boolean,
  ): Promise<void> => {
    await updateDeckCardPrinting(deckId, deckCardId, printingId, isFoil);
  },
);
