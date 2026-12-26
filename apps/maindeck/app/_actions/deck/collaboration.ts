"use server";

import "server-only";
import { z } from "zod";
import { requireDeckOwner, requireDeckCollaborator } from "@maindeck/lib/auth/deck-access";
import { withActionLogging } from "@maindeck/utils/telemetry";
import {
  approveDeckProposal as approveProposal,
  listDeckProposals as listProposals,
  rejectDeckProposal as rejectProposal,
  submitDeckProposal as submitProposal,
  type DeckProposalView,
} from "@maindeck/lib/deck/collaboration/service";
import { updateDeck } from "@maindeck/lib/deck/repo";
import {
  revisionDeltaSchema,
  type RevisionDelta,
} from "@maindeck/lib/deck/revision/deltas";
import {
  deckProposalsTag,
  deckTag,
  invalidateTags,
} from "@maindeck/lib/deck/cache-tags";

const proposalChangesSchema = z.array(revisionDeltaSchema).min(1);

export const toggleDeckCollaboration = withActionLogging(
  "deck.toggleCollaboration",
  async (deckId: string, enabled: boolean): Promise<void> => {
    await requireDeckOwner(deckId);

    await updateDeck(deckId, { collaborationEnabled: enabled });

    invalidateTags([deckTag(deckId)]);
  },
);

export const submitDeckProposal = withActionLogging(
  "deck.submitProposal",
  async (
    deckId: string,
    changes: RevisionDelta[],
    message?: string,
  ): Promise<string> => {
    const { userId } = await requireDeckCollaborator(deckId);
    const deltas = proposalChangesSchema.parse(changes);

    const proposalId = await submitProposal(deckId, userId, deltas, message);

    invalidateTags([deckProposalsTag(deckId)]);
    return proposalId;
  },
);

export const listDeckProposals = withActionLogging(
  "deck.listProposals",
  async (deckId: string): Promise<DeckProposalView[]> => {
    await requireDeckOwner(deckId);

    return listProposals(deckId);
  },
);

export const approveDeckProposal = withActionLogging(
  "deck.approveProposal",
  async (deckId: string, proposalId: string): Promise<void> => {
    const { userId: ownerId } = await requireDeckOwner(deckId);

    await approveProposal(deckId, ownerId, proposalId);

    invalidateTags([deckProposalsTag(deckId)]);
  },
);

export const rejectDeckProposal = withActionLogging(
  "deck.rejectProposal",
  async (deckId: string, proposalId: string): Promise<void> => {
    const { userId: ownerId } = await requireDeckOwner(deckId);

    await rejectProposal(deckId, ownerId, proposalId);

    invalidateTags([deckProposalsTag(deckId)]);
  },
);
