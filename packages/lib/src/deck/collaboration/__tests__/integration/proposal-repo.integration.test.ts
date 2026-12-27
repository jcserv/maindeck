import { prisma } from "@maindeck/db";
import {
  seedDeck,
  seedUser,
} from "@maindeck/lib/__tests__/integration/fixtures";
import { describe, expect, it } from "vitest";
import {
  countPendingProposals,
  createPendingProposal,
  findProposalsForDeck,
  resolvePendingProposal,
} from "../../proposal-repo";

describe("findProposalsForDeck", () => {
  it("lists pending Proposals first, then approved, then rejected, newest first in each", async () => {
    const deck = await seedDeck();
    const proposer = await seedUser();
    const proposal = { deckId: deck.id, proposerId: proposer.id, changes: [] };
    await prisma.deckProposal.createMany({
      data: [
        { ...proposal, id: "rejected", status: "REJECTED" },
        { ...proposal, id: "approved", status: "APPROVED" },
        { ...proposal, id: "older", createdAt: new Date("2026-01-01") },
        { ...proposal, id: "newer", createdAt: new Date("2026-01-02") },
      ],
    });

    const proposals = await findProposalsForDeck(deck.id);

    expect(proposals.map((p) => p.id)).toEqual([
      "newer",
      "older",
      "approved",
      "rejected",
    ]);
  });
});

describe("countPendingProposals", () => {
  it("counts the Deck's pending Proposals, not its resolved ones or another Deck's", async () => {
    const deck = await seedDeck();
    const otherDeck = await seedDeck();
    const proposer = await seedUser();
    const proposal = { deckId: deck.id, proposerId: proposer.id, changes: [] };
    await prisma.deckProposal.createMany({
      data: [
        proposal,
        proposal,
        { ...proposal, status: "APPROVED" },
        { ...proposal, status: "REJECTED" },
        { ...proposal, deckId: otherDeck.id },
      ],
    });

    expect(await countPendingProposals(deck.id)).toBe(2);
  });
});

describe("resolvePendingProposal", () => {
  it("lets only one of two simultaneous decisions through", async () => {
    const deck = await seedDeck();
    const proposer = await seedUser();
    const { id: proposalId } = await createPendingProposal({
      deckId: deck.id,
      proposerId: proposer.id,
      changes: [],
      message: null,
    });
    const decision = { proposalId, deckId: deck.id, resolvedById: deck.userId };

    const results = await Promise.all([
      resolvePendingProposal({ ...decision, status: "APPROVED" }),
      resolvePendingProposal({ ...decision, status: "REJECTED" }),
    ]);

    expect(results.map((r) => r.count).sort()).toEqual([0, 1]);
  });
});
