import type { DbClient } from "@maindeck/lib/db/repo";
import { createCategories, findCategoryOrders } from "./category-repo";

/**
 * Create any missing `DeckCategory` rows for `names`, appended after the
 * deck's current max sortOrder in the order given. Existing names are left
 * untouched. Runs against the caller's transaction so registry creation
 * commits or rolls back with the writes that depend on it.
 */
export async function ensureDeckCategories(
  tx: DbClient,
  deckId: string,
  names: readonly string[],
): Promise<void> {
  if (names.length === 0) return;

  const existing = await findCategoryOrders(deckId, tx);
  const known = new Set(existing.map((c) => c.name));
  const missing = [...new Set(names)].filter((name) => !known.has(name));
  if (missing.length === 0) return;

  let nextOrder =
    existing.reduce((max, c) => Math.max(max, c.sortOrder), -1) + 1;
  await createCategories(
    missing.map((name) => ({ deckId, name, sortOrder: nextOrder++ })),
    tx,
  );
}
