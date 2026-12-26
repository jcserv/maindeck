import "server-only";
import { prisma } from "@maindeck/db";
import type { Prisma } from "@maindeck/db/generated/prisma/client";
import { ProposalStatus } from "@maindeck/db/generated/prisma/enums";
import type { DbClient } from "@maindeck/lib/db/repo";

export function createPendingProposal(
  data: {
    deckId: string;
    proposerId: string;
    changes: Prisma.InputJsonValue;
    message: string | null;
  },
  db: DbClient = prisma,
) {
  return db.deckProposal.create({
    data: {
      deckId: data.deckId,
      proposerId: data.proposerId,
      status: ProposalStatus.PENDING,
      changes: data.changes,
      message: data.message,
    },
    select: { id: true },
  });
}

export function findProposalsForDeck(deckId: string, db: DbClient = prisma) {
  return db.deckProposal.findMany({
    where: { deckId },
    orderBy: [{ status: "asc" }, { createdAt: "desc" }],
    select: {
      id: true,
      status: true,
      changes: true,
      message: true,
      createdAt: true,
      resolvedAt: true,
      proposer: { select: { id: true, username: true, image: true } },
    },
  });
}

export function countPendingProposals(deckId: string, db: DbClient = prisma) {
  return db.deckProposal.count({
    where: { deckId, status: ProposalStatus.PENDING },
  });
}

export function resolvePendingProposal(
  args: {
    proposalId: string;
    deckId: string;
    status: ProposalStatus;
    resolvedById: string;
  },
  db: DbClient = prisma,
) {
  return db.deckProposal.updateMany({
    where: {
      id: args.proposalId,
      deckId: args.deckId,
      status: ProposalStatus.PENDING,
    },
    data: {
      status: args.status,
      resolvedById: args.resolvedById,
      resolvedAt: new Date(),
    },
  });
}

export function findProposalChangesOrThrow(
  proposalId: string,
  db: DbClient = prisma,
) {
  return db.deckProposal.findUniqueOrThrow({
    where: { id: proposalId },
    select: { proposerId: true, changes: true },
  });
}
