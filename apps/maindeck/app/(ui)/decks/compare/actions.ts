"use server";

import { loadTextComparison } from "@maindeck/lib/deck/compare/queries";
import type { DeckComparisonResult } from "@maindeck/lib/deck/compare/comparison";

export async function compareFromPaste(
  a: string,
  text: string,
): Promise<DeckComparisonResult> {
  return loadTextComparison(a, text);
}
