import { prisma } from "@maindeck/db";
import {
  seedDeck,
  seedUser,
} from "@maindeck/lib/__tests__/integration/fixtures";
import { describe, expect, it } from "vitest";
import { findLatestRevision, findRevisionsForDeck } from "../../repo";

async function seedRevisions() {
  const [owner, editor] = [await seedUser(), await seedUser()];
  const deck = await seedDeck({ userId: owner.id });
  const revision = { deckId: deck.id, userId: owner.id, changes: [] };
  await prisma.deckRevision.createMany({
    data: [
      {
        ...revision,
        id: "created-first-edited-last",
        createdAt: new Date("2026-01-01"),
        updatedAt: new Date("2026-01-04"),
      },
      {
        ...revision,
        id: "created-last",
        createdAt: new Date("2026-01-03"),
        updatedAt: new Date("2026-01-03"),
      },
      {
        ...revision,
        id: "by-editor",
        userId: editor.id,
        createdAt: new Date("2026-01-02"),
        updatedAt: new Date("2026-01-05"),
      },
    ],
  });
  return { deck, owner };
}

describe("Revisions of a Deck", () => {
  it("are listed by last edit, newest first", async () => {
    const { deck } = await seedRevisions();

    const revisions = await findRevisionsForDeck(deck.id);

    expect(revisions.map((r) => r.id)).toEqual([
      "by-editor",
      "created-first-edited-last",
      "created-last",
    ]);
  });

  it("resolve to the user's own last edited one as the latest", async () => {
    const { deck, owner } = await seedRevisions();

    const latest = await findLatestRevision(deck.id, owner.id);

    expect(latest?.id).toBe("created-first-edited-last");
  });
});
