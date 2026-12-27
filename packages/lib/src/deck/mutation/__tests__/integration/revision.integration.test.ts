import { prisma } from "@maindeck/db";
import type { Prisma } from "@maindeck/db/generated/prisma/client";
import { Zone } from "@maindeck/db/generated/prisma/enums";
import {
  seedDeck,
  seedUser,
} from "@maindeck/lib/__tests__/integration/fixtures";
import type { RevisionDelta } from "@maindeck/lib/deck/revision/deltas";
import { describe, expect, it } from "vitest";
import { recordDeckRevisionTx } from "../../revision";

const MINUTE_MS = 60_000;

const delta: RevisionDelta = {
  cardId: 1,
  cardName: "Lightning Bolt",
  zone: Zone.MAINBOARD,
  categories: [],
  delta: 1,
};

function seedRevision(
  deck: { id: string; userId: string },
  changes: Prisma.InputJsonValue,
  ageMs = 0,
) {
  return prisma.deckRevision.create({
    data: {
      deckId: deck.id,
      userId: deck.userId,
      changes,
      updatedAt: new Date(Date.now() - ageMs),
    },
  });
}

function storedRevisions(deckId: string) {
  return prisma.deckRevision.findMany({
    where: { deckId },
    orderBy: { updatedAt: "asc" },
    select: { id: true, userId: true, changes: true },
  });
}

describe("recording a Deck edit", () => {
  it("writes no Revision when nothing changed", async () => {
    const deck = await seedDeck();

    await recordDeckRevisionTx(prisma, deck.id, deck.userId, []);

    expect(await storedRevisions(deck.id)).toEqual([]);
  });

  it("starts a Revision when the Deck has none", async () => {
    const deck = await seedDeck();

    await recordDeckRevisionTx(prisma, deck.id, deck.userId, [delta]);

    expect(await storedRevisions(deck.id)).toEqual([
      { id: expect.any(String), userId: deck.userId, changes: [delta] },
    ]);
  });

  it("gives a second editor their own Revision inside the first editor's merge window", async () => {
    const deck = await seedDeck();
    const editor = await seedUser();
    const first = await seedRevision(deck, [delta], MINUTE_MS);

    await recordDeckRevisionTx(prisma, deck.id, editor.id, [delta]);

    expect(await storedRevisions(deck.id)).toEqual([
      { id: first.id, userId: deck.userId, changes: [delta] },
      { id: expect.any(String), userId: editor.id, changes: [delta] },
    ]);
  });

  it("starts a new Revision once the merge window has passed", async () => {
    const deck = await seedDeck();
    const old = await seedRevision(deck, [delta], 10 * MINUTE_MS);
    const shock = { ...delta, cardId: 2, cardName: "Shock" };

    await recordDeckRevisionTx(prisma, deck.id, deck.userId, [shock]);

    expect(await storedRevisions(deck.id)).toEqual([
      { id: old.id, userId: deck.userId, changes: [delta] },
      { id: expect.any(String), userId: deck.userId, changes: [shock] },
    ]);
  });

  it.each([
    {
      name: "adds up quantities for the same Card",
      stored: [delta],
      incoming: { ...delta, delta: 2 },
      merged: [{ ...delta, delta: 3 }],
    },
    {
      name: "reads a legacy single-category payload",
      stored: [
        {
          cardId: 1,
          cardName: "Lightning Bolt",
          zone: Zone.MAINBOARD,
          category: "Burn",
          delta: 1,
        },
      ],
      incoming: { ...delta, delta: 2 },
      merged: [{ ...delta, delta: 3 }],
    },
    {
      name: "treats a malformed payload as empty",
      stored: [{ bad: "data" }],
      incoming: delta,
      merged: [delta],
    },
  ])(
    "$name when it merges into a recent Revision",
    async ({ stored, incoming, merged }) => {
      const deck = await seedDeck();
      const recent = await seedRevision(deck, stored, MINUTE_MS);

      await recordDeckRevisionTx(prisma, deck.id, deck.userId, [incoming]);

      expect(await storedRevisions(deck.id)).toEqual([
        { id: recent.id, userId: deck.userId, changes: merged },
      ]);
    },
  );

  it("deletes a recent Revision that the edit cancels out", async () => {
    const deck = await seedDeck();
    await seedRevision(deck, [delta], MINUTE_MS);

    await recordDeckRevisionTx(prisma, deck.id, deck.userId, [
      { ...delta, delta: -1 },
    ]);

    expect(await storedRevisions(deck.id)).toEqual([]);
  });

  it("keeps a recent Revision and its inverse apart when merging is skipped", async () => {
    const deck = await seedDeck();
    const recent = await seedRevision(deck, [delta], MINUTE_MS);
    const inverse = { ...delta, delta: -1 };

    await recordDeckRevisionTx(prisma, deck.id, deck.userId, [inverse], {
      skipMerge: true,
    });

    expect(await storedRevisions(deck.id)).toEqual([
      { id: recent.id, userId: deck.userId, changes: [delta] },
      { id: expect.any(String), userId: deck.userId, changes: [inverse] },
    ]);
  });
});
