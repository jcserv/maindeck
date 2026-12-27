import { prisma } from "@maindeck/db";
import {
  seedDeck,
  seedPrinting,
  seedUser,
} from "@maindeck/lib/__tests__/integration/fixtures";
import { describe, expect, it } from "vitest";
import { deleteUser, upsertFollow } from "../../repo";

describe("upsertFollow", () => {
  it("keeps one follow with its original date when repeated", async () => {
    const [follower, followed] = [await seedUser(), await seedUser()];
    const createdAt = new Date("2026-01-01");
    await prisma.follow.create({
      data: { followerId: follower.id, followingId: followed.id, createdAt },
    });

    await upsertFollow(follower.id, followed.id);

    expect(await prisma.follow.findMany()).toEqual([
      { followerId: follower.id, followingId: followed.id, createdAt },
    ]);
  });
});

describe("deleteUser", () => {
  it("removes everything the user owns and keeps the Decks and Proposals of others", async () => {
    const [leaving, staying] = [await seedUser(), await seedUser()];
    const deck = await seedDeck({ userId: leaving.id });
    const fork = await seedDeck({ userId: staying.id, forkedFromId: deck.id });
    const printing = await seedPrinting();
    await prisma.holding.create({
      data: { userId: leaving.id, printingId: printing.id },
    });
    await upsertFollow(leaving.id, staying.id);
    await upsertFollow(staying.id, leaving.id);
    const proposal = await prisma.deckProposal.create({
      data: {
        deckId: fork.id,
        proposerId: staying.id,
        changes: [],
        resolvedById: leaving.id,
      },
    });

    await deleteUser(leaving.id);

    expect(
      await prisma.deck.findMany({ select: { id: true, forkedFromId: true } }),
    ).toEqual([{ id: fork.id, forkedFromId: null }]);
    expect(await prisma.holding.count()).toBe(0);
    expect(await prisma.follow.count()).toBe(0);
    expect(
      await prisma.deckProposal.findMany({
        select: { id: true, resolvedById: true },
      }),
    ).toEqual([{ id: proposal.id, resolvedById: null }]);
  });
});
