import "server-only";
import { DeckKind, Visibility } from "@maindeck/db/generated/prisma/enums";
import { withTransaction } from "@maindeck/lib/db/repo";
import { findDistinctDeckCardIds } from "../card/repo";
import { ensureDeckCategories } from "../category/registry";
import { applyChanges } from "../mutation/index";
import { planPackageApply, type PackageCard } from "./apply-plan";
import { findDeckFormatOrThrow, findPackageWithCards } from "../repo";

type ViewablePackage = { cards: PackageCard[]; categoryNames: string[] };

/**
 * Resolves to `null` on missing, non-package, and PRIVATE-and-not-owner ids,
 * so callers can 404 on all three and nobody can probe which package ids
 * exist.
 */
async function loadViewablePackage(
  packageId: string,
  viewerId: string,
): Promise<ViewablePackage | null> {
  const pkg = await findPackageWithCards(packageId);
  if (
    !pkg ||
    pkg.kind !== DeckKind.PACKAGE ||
    (pkg.visibility === Visibility.PRIVATE && pkg.userId !== viewerId)
  ) {
    return null;
  }

  return {
    categoryNames: pkg.categories.map((c) => c.name),
    cards: pkg.cards.map((c) => ({
      cardId: c.cardId,
      cardName: c.card.name,
      typeLine: c.card.typeLine,
      zone: c.zone,
      quantity: c.quantity,
      printingId: c.printingId,
      isFoil: c.isFoil,
      categories: c.categoryLinks.map((l) => l.deckCategory.name),
    })),
  };
}

export type ApplyPackageResult = { added: number; skipped: string[] };

/**
 * One-time copy of a package's cards into the caller's deck. Later edits to
 * the package don't propagate. The package's categories are registered on the
 * deck (in the package's order) before the cards that reference them land.
 * Resolves to `null` when the package is not viewable by `userId`.
 */
export async function applyPackageToDeck(
  deckId: string,
  userId: string,
  packageId: string,
): Promise<ApplyPackageResult | null> {
  const [pkg, deck, existing] = await Promise.all([
    loadViewablePackage(packageId, userId),
    findDeckFormatOrThrow(deckId),
    findDistinctDeckCardIds(deckId),
  ]);
  if (pkg === null) return null;

  const { changes, skipped } = planPackageApply(
    pkg.cards,
    new Set(existing.map((r) => r.cardId)),
    deck.format,
  );
  if (changes.length === 0) return { added: 0, skipped };

  const used = new Set(
    changes.flatMap((c) => (c.op === "add" ? c.categories : [])),
  );
  await withTransaction(async (tx) => {
    await ensureDeckCategories(
      tx,
      deckId,
      pkg.categoryNames.filter((name) => used.has(name)),
    );
    await applyChanges(deckId, userId, changes, { tx });
  });

  const added = changes.reduce(
    (sum, c) => sum + (c.op === "add" ? c.quantity : 0),
    0,
  );
  return { added, skipped };
}
