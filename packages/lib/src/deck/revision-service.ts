import "server-only";
import { findDeckCardQuantities } from "./card-repo";
import { findCategoryNames } from "./category-repo";
import { applyChanges } from "./mutation/index";
import {
  deltaKey,
  deltasToBulkChanges,
  invertDeltas,
  parseRevisionDeltas,
  type RevisionDelta,
} from "./revision";
import { findRevisionChanges, findRevisionsForDeck } from "./revision-repo";

function filterDeltas(
  deltas: RevisionDelta[],
  deltaKeys: string[] | undefined,
): RevisionDelta[] {
  if (deltaKeys === undefined) return deltas;
  if (!Array.isArray(deltaKeys)) return [];
  const allowed = new Set(deltaKeys.filter((k): k is string => typeof k === "string"));
  if (allowed.size === 0) return [];
  return deltas.filter((d) => allowed.has(deltaKey(d)));
}

export type RevisionView = {
  id: string;
  createdAt: Date;
  updatedAt: Date;
  changes: RevisionDelta[];
};

export async function listDeckRevisions(
  deckId: string,
): Promise<RevisionView[]> {
  const rows = await findRevisionsForDeck(deckId);

  return rows.map((r) => ({
    id: r.id,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    changes: parseRevisionDeltas(r.changes),
  }));
}

export async function revertDeckRevision(
  deckId: string,
  userId: string,
  revisionId: string,
  deltaKeys?: string[],
): Promise<void> {
  const revision = await findRevisionChanges(revisionId);

  if (!revision || revision.deckId !== deckId) {
    throw new Error("Not found or unauthorized");
  }

  const allDeltas = parseRevisionDeltas(revision.changes);
  const deltas = filterDeltas(allDeltas, deltaKeys);
  if (deltas.length === 0) return;

  const inverted = invertDeltas(deltas);

  const [rows, categories] = await Promise.all([
    findDeckCardQuantities(deckId),
    findCategoryNames(deckId),
  ]);

  const existing = rows.map((r) => ({
    deckCardId: r.id,
    cardId: r.cardId,
    zone: r.zone,
    quantity: r.quantity,
  }));

  const changes = deltasToBulkChanges(
    inverted,
    existing,
    new Set(categories.map((c) => c.name)),
  );
  if (changes.length === 0) return;

  await applyChanges(deckId, userId, changes, { skipMerge: true });
}
