import "server-only";
import { Zone } from "@maindeck/db/generated/prisma/enums";
import { withTransaction, type DbClient } from "@maindeck/lib/db/repo";
import {
  findCategoryMemberCards,
  findDeckCardWithCategories,
  findDeckCardZone,
  findMainboardCardsForAutogen,
} from "./card-repo";
import { classifyCard, type AutogenPreset } from "./category-autogen";
import { ensureDeckCategories } from "./category-registry";
import {
  createCategory,
  deleteCategory,
  findCategoryId,
  findCategoryIds,
  findKnownCategoryNames,
  findLastCategoryOrder,
  renameCategory,
  updateCategoryOrders,
} from "./category-repo";
import { normalizeCategory } from "./constants";
import type { CategoryDeleteMode } from "./forms";
import { applyChanges } from "./mutation/index";

/**
 * A MAINBOARD card's ordered memberships, `[0]` = primary. Cards can belong to
 * several subcategories; the primary is where the card renders in full (and
 * what section counts tally) — secondaries render ghosted.
 */
type MemberRow = { id: string; categories: string[] };

async function loadCategoryMembers(
  deckId: string,
  categoryName: string,
  db?: DbClient,
): Promise<MemberRow[]> {
  const rows = await findCategoryMemberCards(deckId, categoryName, db);
  return rows.map((r) => ({
    id: r.id,
    categories: r.categoryLinks.map((l) => l.deckCategory.name),
  }));
}

async function checkCategoryExists(
  deckId: string,
  name: string,
): Promise<boolean> {
  const exists = await findCategoryId(deckId, name);
  return exists !== null;
}

async function assertCategoryExists(
  deckId: string,
  name: string,
): Promise<void> {
  if (!(await checkCategoryExists(deckId, name))) {
    throw new Error(`Category "${name}" not found in deck`);
  }
}

/** Create a Mainboard subcategory. Subcategories only apply to MAINBOARD zone. */
export async function createDeckCategory(
  deckId: string,
  name: string,
): Promise<{ id: string; name: string; sortOrder: number }> {
  const last = await findLastCategoryOrder(deckId);

  const maxOrder = last?.sortOrder ?? -1;

  return createCategory({
    deckId,
    name,
    sortOrder: maxOrder + 1,
  });
}

/**
 * Delete a Mainboard subcategory. Behavior depends on `mode`:
 * - `"uncategorize"` (default): the DeckCategory row is deleted and the FK
 *   cascade removes every membership. Cards keep their other memberships;
 *   for cards whose primary was this category, the next membership (if any)
 *   auto-promotes on read.
 * - `"deleteCards"`: DeckCards whose *primary* membership is this category are
 *   removed from the deck (through `applyChanges`, so the revision history
 *   records it). Secondary members just lose the membership via the cascade.
 */
export async function deleteDeckCategory(
  deckId: string,
  userId: string,
  categoryName: string,
  mode: CategoryDeleteMode,
): Promise<void> {
  const category = await findCategoryId(deckId, categoryName);

  if (!category) {
    throw new Error(`Category "${categoryName}" not found`);
  }

  if (mode === "deleteCards") {
    // One transaction: if the registry delete fails, the card removals roll
    // back with it instead of leaving the deck gutted but the category alive.
    await withTransaction(async (tx) => {
      const members = await loadCategoryMembers(deckId, categoryName, tx);
      const primaryMembers = members.filter(
        (m) => m.categories[0] === categoryName,
      );
      if (primaryMembers.length > 0) {
        await applyChanges(
          deckId,
          userId,
          primaryMembers.map((m) => ({
            op: "remove" as const,
            deckCardId: m.id,
          })),
          { tx },
        );
      }
      await deleteCategory(category.id, tx);
    });
    return;
  }

  await deleteCategory(category.id);
}

/**
 * Rename a subcategory. Memberships follow the `DeckCategory.id`, so only the
 * registry row changes.
 */
export async function renameDeckCategory(
  deckId: string,
  oldName: string,
  newName: string,
): Promise<void> {
  if (newName === oldName) return;

  const category = await findCategoryId(deckId, oldName);
  if (!category) {
    throw new Error(`Category "${oldName}" not found`);
  }

  const conflict = await findCategoryId(deckId, newName);
  if (conflict) {
    throw new Error(`Category "${newName}" already exists`);
  }

  await renameCategory(category.id, newName);
}

export async function reorderDeckCategories(
  deckId: string,
  orderedNames: string[],
): Promise<void> {
  const categories = await findCategoryIds(deckId);

  const categoryByName = new Map(categories.map((c) => [c.name, c.id]));

  for (const name of orderedNames) {
    if (!categoryByName.has(name)) {
      throw new Error(`Category "${name}" not found in deck`);
    }
  }

  await updateCategoryOrders(
    orderedNames.map((name) => categoryByName.get(name)!),
  );
}

/**
 * Move a card between zones. Leaving MAINBOARD clears all category
 * memberships (subcategories are MAINBOARD-only).
 */
export async function moveCardZone(
  deckId: string,
  userId: string,
  deckCardId: string,
  nextZone: Zone,
): Promise<void> {
  const sourceCard = await findDeckCardZone(deckCardId);

  if (!sourceCard || sourceCard.deckId !== deckId) {
    throw new Error("Card not found or unauthorized");
  }

  if (sourceCard.zone === nextZone) return;

  await applyChanges(deckId, userId, [
    { op: "move", deckCardId, zone: nextZone, categories: [] },
  ]);
}

/**
 * Move a card to a specific zone and (for MAINBOARD) subcategory. Thin wrapper
 * so drag-and-drop callers route through one entrypoint. A MAINBOARD target
 * category becomes the card's primary while other memberships are preserved;
 * a null MAINBOARD target (the Uncategorized bucket) clears every membership.
 */
export async function moveCardTo(
  deckId: string,
  userId: string,
  deckCardId: string,
  nextZone: Zone,
  nextCategory: string | null,
): Promise<void> {
  const normalizedCategory =
    nextCategory === null ? null : normalizeCategory(nextCategory);

  if (normalizedCategory !== null && nextZone !== Zone.MAINBOARD) {
    throw new Error("Subcategories only apply to MAINBOARD cards");
  }

  const sourceCard = await findDeckCardWithCategories(deckCardId);

  if (!sourceCard || sourceCard.deckId !== deckId) {
    throw new Error("Card not found or unauthorized");
  }

  // If the target subcategory was deleted (by this user in another tab or
  // by a collaborator) between menu-open and dispatch, degrade to an
  // uncategorized MAINBOARD move rather than throwing, which would trip the
  // error boundary. See issue #88.
  let effectiveCategory = normalizedCategory;
  if (
    nextZone === Zone.MAINBOARD &&
    normalizedCategory !== null &&
    !(await checkCategoryExists(deckId, normalizedCategory))
  ) {
    effectiveCategory = null;
  }

  const current = sourceCard.categoryLinks.map((l) => l.deckCategory.name);
  const nextCategories =
    nextZone !== Zone.MAINBOARD || effectiveCategory === null
      ? []
      : [
          effectiveCategory,
          ...current.filter((name) => name !== effectiveCategory),
        ];

  if (
    sourceCard.zone === nextZone &&
    current.join("\u0000") === nextCategories.join("\u0000")
  ) {
    return;
  }

  await applyChanges(deckId, userId, [
    { op: "move", deckCardId, zone: nextZone, categories: nextCategories },
  ]);
}

/**
 * Replace a MAINBOARD card's category memberships wholesale. Order matters:
 * `categories[0]` is the primary. An empty array uncategorizes the card.
 * Validates every name against the deck's category registry.
 */
export async function setCardCategories(
  deckId: string,
  userId: string,
  deckCardId: string,
  categories: string[],
): Promise<void> {
  const normalized: string[] = [];
  for (const raw of categories) {
    const name = normalizeCategory(raw);
    if (name.length === 0) continue;
    if (!normalized.includes(name)) normalized.push(name);
  }

  const sourceCard = await findDeckCardWithCategories(deckCardId);

  if (!sourceCard || sourceCard.deckId !== deckId) {
    throw new Error("Card not found or unauthorized");
  }

  if (sourceCard.zone !== Zone.MAINBOARD) {
    throw new Error("Subcategories only apply to MAINBOARD cards");
  }

  let effective = normalized;
  if (normalized.length > 0) {
    const known = await findKnownCategoryNames(deckId, normalized);
    const knownNames = new Set(known.map((c) => c.name));
    // A category can be deleted (by this user in another tab or by a
    // collaborator) while a move-card menu still shows it. Silently drop
    // such stale names instead of throwing, which would trip the error
    // boundary. See issue #88.
    effective = normalized.filter((name) => knownNames.has(name));
  }

  const current = sourceCard.categoryLinks.map((l) => l.deckCategory.name);
  if (current.join("\u0000") === effective.join("\u0000")) return;

  await applyChanges(deckId, userId, [
    {
      op: "move",
      deckCardId,
      zone: Zone.MAINBOARD,
      categories: effective,
    },
  ]);
}

/**
 * Bulk-move every DeckCard whose *primary* membership is `sourceCategory` to a
 * destination zone+subcategory in one mutation. A MAINBOARD destination swaps
 * the primary and keeps secondary memberships; non-mainboard destinations
 * clear all memberships (categories are MAINBOARD-only). The empty source
 * DeckCategory row is intentionally kept — deletion is a separate, explicit
 * action.
 */
export async function moveCategoryCards(
  deckId: string,
  userId: string,
  sourceCategory: string,
  targetZone: Zone,
  targetCategory: string | null,
): Promise<void> {
  const normalizedTarget =
    targetCategory === null ? null : normalizeCategory(targetCategory);

  if (normalizedTarget !== null && targetZone !== Zone.MAINBOARD) {
    throw new Error("Subcategories only apply to MAINBOARD cards");
  }
  const nextPrimary =
    targetZone === Zone.MAINBOARD ? normalizedTarget : null;

  if (nextPrimary !== null) {
    await assertCategoryExists(deckId, nextPrimary);
  }

  const members = await loadCategoryMembers(deckId, sourceCategory);
  const primaryMembers = members.filter(
    (m) => m.categories[0] === sourceCategory,
  );
  if (primaryMembers.length === 0) return;

  // No-op: cards already lead with the destination category.
  if (targetZone === Zone.MAINBOARD && nextPrimary === sourceCategory) {
    return;
  }

  await applyChanges(
    deckId,
    userId,
    primaryMembers.map((m) => ({
      op: "move" as const,
      deckCardId: m.id,
      zone: targetZone,
      categories:
        nextPrimary === null
          ? []
          : [
              nextPrimary,
              ...m.categories.filter(
                (name) => name !== sourceCategory && name !== nextPrimary,
              ),
            ],
    })),
  );
}

/**
 * Automatically assign categories to MAINBOARD DeckCards by reclassifying
 * every card under the chosen preset. Existing memberships are overwritten so
 * switching presets reorganizes the deck as the user expects; cards the preset
 * can't classify keep their current memberships.
 *
 * Two presets:
 * - `"byType"` — buckets by `Card.mainType` (Creatures, Instants, …)
 * - `"commanderTemplate"` — priority-ordered oracle-text heuristic suitable for
 *   Commander: Lands → Ramp → Boardwipes → Removal → Card advantage → Gameplan
 */
export async function autogenerateCategories(
  deckId: string,
  userId: string,
  preset: AutogenPreset,
): Promise<void> {
  const mainboardCards = await findMainboardCardsForAutogen(deckId);

  if (mainboardCards.length === 0) return;

  const assignments = new Map<string, string[]>(); // categoryName → deckCardIds

  for (const dc of mainboardCards) {
    const categoryName = classifyCard(dc.card, preset);
    if (categoryName === null) continue;

    const normalized = normalizeCategory(categoryName);
    const ids = assignments.get(normalized) ?? [];
    ids.push(dc.id);
    assignments.set(normalized, ids);
  }

  if (assignments.size === 0) return;

  // Registry creation and the membership writes commit or roll back
  // together, so a mid-flight failure can't leave phantom categories.
  await withTransaction(async (tx) => {
    await ensureDeckCategories(tx, deckId, [...assignments.keys()]);
    await applyChanges(
      deckId,
      userId,
      [...assignments].flatMap(([name, ids]) =>
        ids.map((deckCardId) => ({
          op: "move" as const,
          deckCardId,
          zone: Zone.MAINBOARD,
          categories: [name],
        })),
      ),
      { tx },
    );
  });
}
