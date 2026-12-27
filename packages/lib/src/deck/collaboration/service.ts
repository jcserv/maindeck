import "server-only";
import { ProposalStatus } from "@maindeck/db/generated/prisma/enums";
import { withTransaction, type DbClient } from "@maindeck/lib/db/repo";
import { findDeckCardQuantities } from "../card/repo";
import { findCategoryNames } from "../category/repo";
import { StructuralViolation } from "../mutation/errors";
import { applyChanges } from "../mutation/apply";
import { loadSnapshotForDeck } from "../mutation/snapshot";
import { planMutation } from "../mutation/plan";
import type { ExistingDeckCard } from "../mutation/diff";
import type { PlannedChange } from "../mutation/types";
import {
  createPendingProposal,
  findProposalChangesOrThrow,
  findProposalsForDeck,
  resolvePendingProposal,
} from "./proposal-repo";
import { acquireDeckAdvisoryLock } from "../repo";
import {
  deltaKey,
  deltasToBulkChanges,
  revisionDeltaSchema,
  type RevisionDelta,
} from "../revision/deltas";

/**
 * Builds the write plan for a set of revision deltas against the deck's
 * current state. Shared by submit (dry run, nothing committed) and approve
 * (the real application), so both see the exact same "is this still valid"
 * answer relative to whatever the deck looks like right now.
 */
async function planProposalChanges(
  deckId: string,
  deltas: readonly RevisionDelta[],
  tx?: DbClient,
): Promise<PlannedChange[]> {
  const [rows, categories] = await Promise.all([
    findDeckCardQuantities(deckId, tx),
    findCategoryNames(deckId, tx),
  ]);

  const existing: ExistingDeckCard[] = rows.map((r) => ({
    deckCardId: r.id,
    cardId: r.cardId,
    zone: r.zone,
    quantity: r.quantity,
  }));

  const existingByKey = new Map(existing.map((e) => [deltaKey(e), e]));
  for (const d of deltas) {
    if (d.delta < 0 && !existingByKey.has(deltaKey(d))) {
      throw new Error(
        `Proposal is stale — "${d.cardName}" is no longer on the deck.`,
      );
    }
  }

  return deltasToBulkChanges(
    deltas,
    existing,
    new Set(categories.map((c) => c.name)),
  );
}

export async function submitDeckProposal(
  deckId: string,
  proposerId: string,
  deltas: RevisionDelta[],
  message?: string,
): Promise<string> {
  const plannedChanges = await planProposalChanges(deckId, deltas);
  const before = await loadSnapshotForDeck(deckId, plannedChanges);
  const { structural, missingDeckCardId } = planMutation(
    before,
    plannedChanges,
  );
  if (structural.length > 0) {
    throw new StructuralViolation(structural);
  }
  if (missingDeckCardId !== null) {
    throw new Error("Proposal references a card that is no longer on the deck.");
  }

  const proposal = await createPendingProposal({
    deckId,
    proposerId,
    changes: deltas,
    message: message?.trim() || null,
  });

  return proposal.id;
}

export type DeckProposalView = {
  id: string;
  status: ProposalStatus;
  changes: RevisionDelta[];
  message: string | null;
  createdAt: Date;
  resolvedAt: Date | null;
  proposer: { id: string; username: string; image: string | null };
};

export async function listDeckProposals(
  deckId: string,
): Promise<DeckProposalView[]> {
  const rows = await findProposalsForDeck(deckId);

  // PENDING sorts first: enum declaration order (PENDING, APPROVED,
  // REJECTED) already matches `status: "asc"` on the Postgres enum type.
  return rows.map((r) => ({
    id: r.id,
    status: r.status,
    changes: revisionDeltaSchema.array().parse(r.changes),
    message: r.message,
    createdAt: r.createdAt,
    resolvedAt: r.resolvedAt,
    proposer: r.proposer,
  }));
}

export async function approveDeckProposal(
  deckId: string,
  ownerId: string,
  proposalId: string,
): Promise<void> {
  await withTransaction(async (tx) => {
    // Serializes all approvals for this deck so two different PENDING
    // proposals can't both plan against "no existing row" for the same
    // new card and each emit a duplicate `create`. Auto-released on
    // commit/rollback.
    await acquireDeckAdvisoryLock(deckId, tx);

    // Atomic compare-and-swap: only one concurrent caller can flip a
    // given proposal off PENDING. The `count === 0` branch collapses
    // "not found" and "already resolved" into one message — safe because
    // production error messages are redacted by Next.js regardless.
    const { count } = await resolvePendingProposal(
      {
        proposalId,
        deckId,
        status: ProposalStatus.APPROVED,
        resolvedById: ownerId,
      },
      tx,
    );
    if (count === 0) {
      throw new Error("Proposal has already been resolved");
    }

    const proposal = await findProposalChangesOrThrow(proposalId, tx);
    const deltas = revisionDeltaSchema.array().parse(proposal.changes);

    // Re-validated against current deck state (may have drifted since
    // submission); a stale proposal throws here, rolling back the CAS
    // flip above too, so the proposal is left cleanly PENDING rather
    // than stuck "approved but not applied".
    const plannedChanges = await planProposalChanges(deckId, deltas, tx);

    // Attributed to the proposer, not the owner, so the resulting
    // DeckRevision credits the contributor who made the change.
    await applyChanges(deckId, proposal.proposerId, plannedChanges, { tx });
  });
}

export async function rejectDeckProposal(
  deckId: string,
  ownerId: string,
  proposalId: string,
): Promise<void> {
  await withTransaction(async (tx) => {
    // Same CAS guard as approve; no advisory lock needed since reject
    // never touches `DeckCard`, so there's no write to serialize against.
    const { count } = await resolvePendingProposal(
      {
        proposalId,
        deckId,
        status: ProposalStatus.REJECTED,
        resolvedById: ownerId,
      },
      tx,
    );
    if (count === 0) {
      throw new Error("Proposal has already been resolved");
    }
  });
}
