import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@maindeck/db", () => ({
  prisma: { deckLike: { findUnique: vi.fn() } },
}));

import { prisma } from "@maindeck/db";
import { hasViewerLikedDeck } from "../repo";

const mockLikeFindUnique = vi.mocked(prisma.deckLike.findUnique);

const DECK_ID = "deck-1";
const USER_ID = "user-1";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("hasViewerLikedDeck", () => {
  it("returns false immediately when no userId is supplied (anonymous viewer)", async () => {
    const result = await hasViewerLikedDeck(DECK_ID, undefined);

    expect(result).toBe(false);
    expect(mockLikeFindUnique).not.toHaveBeenCalled();
  });

  it("returns true when a like row exists for the user/deck pair", async () => {
    mockLikeFindUnique.mockResolvedValue({ userId: USER_ID } as never);

    const result = await hasViewerLikedDeck(DECK_ID, USER_ID);

    expect(result).toBe(true);
    expect(mockLikeFindUnique).toHaveBeenCalledWith({
      where: { userId_deckId: { userId: USER_ID, deckId: DECK_ID } },
      select: { userId: true },
    });
  });

  it("returns false when no like row exists", async () => {
    mockLikeFindUnique.mockResolvedValue(null);

    const result = await hasViewerLikedDeck(DECK_ID, USER_ID);

    expect(result).toBe(false);
  });
});
