import { prisma } from "@maindeck/db";
import type { Prisma } from "@maindeck/db/generated/prisma/client";
import { Visibility, Zone } from "@maindeck/db/generated/prisma/enums";
import {
  seedCard,
  seedCategory,
  seedDeck,
  seedDeckCard,
} from "@maindeck/lib/__tests__/integration/fixtures";
import { describe, expect, it } from "vitest";
import {
  invalidatedTags,
  signInNewUser,
} from "../../../__tests__/integration/request";
import { listDeckRevisions, revertDeckRevision } from "../../revisions";

function seedRevision(deckId: string, changes: Prisma.InputJsonValue) {
  return prisma.deckRevision.create({
    data: { deckId, userId: "editor", changes },
  });
}

function mainboardDelta(
  card: { id: number; name: string },
  delta: number,
  categories: string[] = [],
) {
  return {
    cardId: card.id,
    cardName: card.name,
    zone: Zone.MAINBOARD,
    categories,
    delta,
  };
}

function storedQuantities(deckId: string) {
  return prisma.deckCard.findMany({
    where: { deckId },
    orderBy: { cardId: "asc" },
    select: { cardId: true, quantity: true },
  });
}

describe("listing the Revisions of a Deck", () => {
  it("shows a viewer current and legacy payloads in the same shape", async () => {
    const deck = await seedDeck({ visibility: Visibility.PUBLIC });
    const revision = await seedRevision(deck.id, [
      {
        cardId: 1,
        cardName: "Sol Ring",
        zone: Zone.MAINBOARD,
        category: null,
        delta: 1,
      },
      {
        cardId: 2,
        cardName: "Arcane Signet",
        zone: Zone.MAINBOARD,
        categories: ["ramp"],
        delta: 1,
      },
    ]);

    expect(await listDeckRevisions(deck.id)).toEqual([
      {
        id: revision.id,
        createdAt: revision.createdAt,
        updatedAt: revision.updatedAt,
        changes: [
          mainboardDelta({ id: 1, name: "Sol Ring" }, 1),
          mainboardDelta({ id: 2, name: "Arcane Signet" }, 1, ["ramp"]),
        ],
      },
    ]);
  });

  it("does not find someone else's private Deck", async () => {
    const deck = await seedDeck({ visibility: Visibility.PRIVATE });
    await seedRevision(deck.id, []);
    await signInNewUser();

    await expect(listDeckRevisions(deck.id)).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("shows a malformed payload as a Revision without changes", async () => {
    const deck = await seedDeck({ visibility: Visibility.PUBLIC });
    await seedRevision(deck.id, { not: "an array" });

    expect(await listDeckRevisions(deck.id)).toMatchObject([{ changes: [] }]);
  });
});

describe("reverting a Revision", () => {
  async function seedTwoCardRevision() {
    const user = await signInNewUser();
    const deck = await seedDeck({ userId: user.id });
    const solRing = await seedCard({ name: "Sol Ring" });
    const signet = await seedCard({ name: "Arcane Signet" });
    await seedDeckCard({ deckId: deck.id, cardId: solRing.id, quantity: 2 });
    await seedDeckCard({ deckId: deck.id, cardId: signet.id, quantity: 1 });
    const revision = await seedRevision(deck.id, [
      mainboardDelta(solRing, 2),
      mainboardDelta(signet, 1),
    ]);
    const unchanged = [
      { cardId: solRing.id, quantity: 2 },
      { cardId: signet.id, quantity: 1 },
    ];
    return { deck, solRing, signet, revision, unchanged };
  }

  it("takes back the added copies and records the inverse as a new Revision", async () => {
    const user = await signInNewUser();
    const deck = await seedDeck({ userId: user.id });
    const solRing = await seedCard({ name: "Sol Ring" });
    await seedDeckCard({ deckId: deck.id, cardId: solRing.id, quantity: 3 });
    const revision = await prisma.deckRevision.create({
      data: {
        deckId: deck.id,
        userId: user.id,
        changes: [mainboardDelta(solRing, 2)],
      },
    });

    await revertDeckRevision(deck.id, revision.id);

    expect(await storedQuantities(deck.id)).toEqual([
      { cardId: solRing.id, quantity: 1 },
    ]);
    const revisions = await prisma.deckRevision.findMany({
      orderBy: { createdAt: "asc" },
    });
    expect(revisions.map(({ changes }) => changes)).toEqual([
      [mainboardDelta(solRing, 2)],
      [mainboardDelta(solRing, -2)],
    ]);
    expect(invalidatedTags()).toContain(`deck:${deck.id}`);
  });

  it("restores a removed Card to the Categories the Deck still has", async () => {
    const user = await signInNewUser();
    const deck = await seedDeck({ userId: user.id });
    await seedCategory({ deckId: deck.id, name: "ramp" });
    const solRing = await seedCard({ name: "Sol Ring" });
    const revision = await seedRevision(deck.id, [
      mainboardDelta(solRing, -2, ["deleted", "ramp"]),
    ]);

    await revertDeckRevision(deck.id, revision.id);

    expect(
      await prisma.deckCard.findMany({
        where: { deckId: deck.id },
        select: {
          cardId: true,
          quantity: true,
          categoryLinks: { select: { deckCategory: { select: { name: true } } } },
        },
      }),
    ).toEqual([
      {
        cardId: solRing.id,
        quantity: 2,
        categoryLinks: [{ deckCategory: { name: "ramp" } }],
      },
    ]);
  });

  it("does not find someone else's Deck", async () => {
    const { deck, revision, unchanged } = await seedTwoCardRevision();
    await signInNewUser();

    await expect(revertDeckRevision(deck.id, revision.id)).rejects.toThrow(
      "NEXT_NOT_FOUND",
    );

    expect(await storedQuantities(deck.id)).toEqual(unchanged);
  });

  it("refuses a Revision of another Deck", async () => {
    const { deck, solRing, unchanged } = await seedTwoCardRevision();
    const foreign = await seedRevision((await seedDeck()).id, [
      mainboardDelta(solRing, 2),
    ]);

    await expect(revertDeckRevision(deck.id, foreign.id)).rejects.toThrow(
      "Not found or unauthorized",
    );

    expect(await storedQuantities(deck.id)).toEqual(unchanged);
  });

  it("refuses a Revision that does not exist", async () => {
    const { deck, unchanged } = await seedTwoCardRevision();

    await expect(
      revertDeckRevision(deck.id, "missing-revision"),
    ).rejects.toThrow("Not found or unauthorized");

    expect(await storedQuantities(deck.id)).toEqual(unchanged);
  });

  it("takes back every change when no selection is given", async () => {
    const { deck, revision } = await seedTwoCardRevision();

    await revertDeckRevision(deck.id, revision.id, undefined);

    expect(await storedQuantities(deck.id)).toEqual([]);
  });

  it("takes back only the selected change", async () => {
    const { deck, solRing, signet, revision } = await seedTwoCardRevision();

    await revertDeckRevision(deck.id, revision.id, [
      `${solRing.id}|${Zone.MAINBOARD}`,
    ]);

    expect(await storedQuantities(deck.id)).toEqual([
      { cardId: signet.id, quantity: 1 },
    ]);
  });

  it("takes back every selected change", async () => {
    const { deck, solRing, signet, revision } = await seedTwoCardRevision();

    await revertDeckRevision(deck.id, revision.id, [
      `${solRing.id}|${Zone.MAINBOARD}`,
      `${signet.id}|${Zone.MAINBOARD}`,
    ]);

    expect(await storedQuantities(deck.id)).toEqual([]);
  });

  it.each([
    { name: "an empty selection", keys: [] },
    { name: "a selection the Revision does not contain", keys: ["0|MAINBOARD"] },
    {
      name: "a selection that is not a list",
      keys: "not-an-array" as unknown as string[],
    },
  ])("changes nothing for $name", async ({ keys }) => {
    const { deck, revision, unchanged } = await seedTwoCardRevision();

    await revertDeckRevision(deck.id, revision.id, keys);

    expect(await storedQuantities(deck.id)).toEqual(unchanged);
    expect(await prisma.deckRevision.count()).toBe(1);
    expect(invalidatedTags()).toEqual([]);
  });

  it("changes nothing for a Revision without changes", async () => {
    const { deck, unchanged } = await seedTwoCardRevision();
    const empty = await seedRevision(deck.id, []);

    await revertDeckRevision(deck.id, empty.id);

    expect(await storedQuantities(deck.id)).toEqual(unchanged);
    expect(await prisma.deckRevision.count()).toBe(2);
    expect(invalidatedTags()).toEqual([]);
  });

  it("changes nothing for a zero-quantity change", async () => {
    const { deck, solRing, unchanged } = await seedTwoCardRevision();
    const noop = await seedRevision(deck.id, [mainboardDelta(solRing, 0)]);

    await revertDeckRevision(deck.id, noop.id, [
      `${solRing.id}|${Zone.MAINBOARD}`,
    ]);

    expect(await storedQuantities(deck.id)).toEqual(unchanged);
    expect(await prisma.deckRevision.count()).toBe(2);
    expect(invalidatedTags()).toEqual([]);
  });
});
