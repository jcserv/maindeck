import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ updateTag: vi.fn() }));
vi.mock("next/navigation", () => ({
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));
vi.mock("@maindeck/lib/auth/session", () => ({
  requireSession: vi.fn(),
}));
vi.mock("@maindeck/db", () => ({
  prisma: {
    deck: {
      update: vi.fn(),
      findUnique: vi.fn(),
    },
  },
}));

import { updateTag } from "next/cache";
import { requireSession } from "@maindeck/lib/auth/session";
import { prisma } from "@maindeck/db";
import { Format, Visibility } from "@maindeck/db/generated/prisma/enums";
import { updateDeck } from "../crud";

const mockSession = vi.mocked(requireSession);
const mockDeckUpdate = vi.mocked(prisma.deck.update);
const mockDeckFindUnique = vi.mocked(prisma.deck.findUnique);
const mockUpdateTag = vi.mocked(updateTag);

const USER_ID = "user-1";
const DECK_ID = "deck-1";

function formDataFrom(entries: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(entries)) fd.set(k, v);
  return fd;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockSession.mockResolvedValue({
    userId: USER_ID,
    email: "test@test.com",
  } as never);
});

describe("updateDeck", () => {
  it("falls back to per-deck tags only when prev row disappears between auth and update", async () => {
    // requireDeckOwner sees the row, then the row is gone before we re-read
    // it for the visibility/userId snapshot. Tags should still be bumped, but
    // without `userId` plumbing — the deck-list / per-deck tags are enough.
    mockDeckFindUnique
      .mockResolvedValueOnce({ userId: USER_ID } as never)
      .mockResolvedValueOnce(null);
    mockDeckUpdate.mockResolvedValue({ id: DECK_ID } as never);

    await updateDeck(
      DECK_ID,
      formDataFrom({
        name: "Renamed",
        format: Format.STANDARD,
        visibility: Visibility.PUBLIC,
      }),
    );

    expect(mockUpdateTag).toHaveBeenCalledWith("deck-list");
    expect(mockUpdateTag).toHaveBeenCalledWith("decks:public");
    expect(mockUpdateTag).toHaveBeenCalledWith(`deck:${DECK_ID}`);
    expect(mockUpdateTag).not.toHaveBeenCalledWith(
      `decks:user:${USER_ID}:public`,
    );
  });
});
