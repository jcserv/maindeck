import "server-only";
import { Prisma } from "@maindeck/db/generated/prisma/client";
import { prisma } from "@maindeck/db";

type FirstPrinting = {
  id: number;
  imageUri: string;
  backImageUri: string | null;
  priceUsd: number | null;
  priceUsdFoil: number | null;
};

type FirstPrintingRow = FirstPrinting & { cardId: number };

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

  const rows = await prisma.$queryRaw<FirstPrintingRow[]>(Prisma.sql`
    SELECT DISTINCT ON (card_id)
      card_id AS "cardId",
      id,
      image_uri AS "imageUri",
      back_image_uri AS "backImageUri",
      price_usd::float8 AS "priceUsd",
      price_usd_foil::float8 AS "priceUsdFoil"
    FROM printing
    WHERE card_id = ANY(${ids}::int[])
    ORDER BY card_id, id
  `);

  return new Map(rows.map(({ cardId, ...printing }) => [cardId, printing]));
}
