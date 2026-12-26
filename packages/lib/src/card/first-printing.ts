import "server-only";
import { findFirstPrintingRows } from "./repo";

type FirstPrinting = {
  id: number;
  imageUri: string;
  backImageUri: string | null;
  priceUsd: number | null;
  priceUsdFoil: number | null;
};

/**
 * The canonical first **Printing** (lowest id) of each given **Card**, keyed
 * by card id. One row per card comes back from the database, however many
 * printings the card has. Prices are plain numbers so the result can cross a
 * `'use cache'` boundary.
 */
export async function getFirstPrintings(
  cardIds: Iterable<number>,
): Promise<Map<number, FirstPrinting>> {
  const ids = [...new Set(cardIds)];
  if (ids.length === 0) return new Map();

  const rows = await findFirstPrintingRows(ids);

  return new Map(rows.map(({ cardId, ...printing }) => [cardId, printing]));
}
