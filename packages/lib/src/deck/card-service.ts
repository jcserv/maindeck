import "server-only";
import {
  selectPrintingId,
  type HeuristicPrinting,
  type PrintingHeuristic,
} from "@maindeck/lib/card/printing-heuristics";
import { findPrintingCardAndFinishes } from "@maindeck/lib/card/repo";
import {
  planBulkCardAction,
  type BulkCardAction,
  type BulkSelectionTarget,
} from "./bulk-actions";
import {
  findDeckCardOwnership,
  findDeckCardsByIdsWithCategories,
  findDeckCardsWithPrintings,
  updateDeckCard,
  updateDeckCardPrintings,
} from "./card-repo";
import { findCategoryNames } from "./category-repo";
import { applyChanges } from "./mutation/index";

export async function applyBulkCardAction(
  deckId: string,
  userId: string,
  targets: BulkSelectionTarget[],
  action: BulkCardAction,
): Promise<void> {
  const ids = [...new Set(targets.map((t) => t.deckCardId))];

  const [rows, categories] = await Promise.all([
    findDeckCardsByIdsWithCategories(deckId, ids),
    findCategoryNames(deckId),
  ]);

  const changes = planBulkCardAction(
    rows.map((r) => ({
      id: r.id,
      zone: r.zone,
      categories: r.categoryLinks.map((l) => l.deckCategory.name),
    })),
    targets,
    action,
    new Set(categories.map((c) => c.name)),
  );
  if (changes.length === 0) return;

  await applyChanges(deckId, userId, changes);
}

export type BulkReselectPrintingsResult = {
  changed: number;
  total: number;
};

type Decimalish = { toString(): string } | null;

function toNumber(value: Decimalish): number | null {
  return value == null ? null : Number(value);
}

export async function reselectDeckPrintings(
  deckId: string,
  heuristic: PrintingHeuristic,
): Promise<BulkReselectPrintingsResult> {
  const rows = await findDeckCardsWithPrintings(deckId);

  const updates: { id: string; printingId: number; isFoil: boolean }[] = [];

  for (const row of rows) {
    const printings: HeuristicPrinting[] = row.card.printings.map((p) => ({
      id: p.id,
      setCode: p.setCode,
      priceUsd: toNumber(p.priceUsd),
      priceUsdFoil: toNumber(p.priceUsdFoil),
    }));

    const nextId = selectPrintingId(
      printings,
      heuristic,
      row.printingId,
      row.isFoil,
    );
    if (nextId === null) continue;

    const next = row.card.printings.find((p) => p.id === nextId);
    // Drop the foil pin if the chosen printing can't be foil.
    /* v8 ignore next -- nextId always comes from this same printings list */
    const isFoil = row.isFoil && (next?.finishes.includes("foil") ?? false);

    updates.push({ id: row.id, printingId: nextId, isFoil });
  }

  if (updates.length > 0) {
    await updateDeckCardPrintings(updates);
  }

  return { changed: updates.length, total: rows.length };
}

export async function updateDeckCardPrinting(
  deckId: string,
  deckCardId: string,
  printingId: number | null,
  isFoil: boolean,
): Promise<void> {
  const deckCard = await findDeckCardOwnership(deckCardId);

  if (!deckCard || deckCard.deckId !== deckId) {
    throw new Error("Not found or unauthorized");
  }

  if (printingId !== null) {
    const printing = await findPrintingCardAndFinishes(printingId);

    if (!printing) {
      throw new Error("Printing not found");
    }

    if (printing.cardId !== deckCard.cardId) {
      throw new Error("Printing does not belong to this card");
    }

    if (isFoil && !printing.finishes.includes("foil")) {
      throw new Error("This printing is not available in foil");
    }
  }

  await updateDeckCard(deckCardId, { printingId, isFoil });
}
