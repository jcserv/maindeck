import { expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ updateTag: vi.fn() }));
vi.mock("@maindeck/lib/auth/session", () => ({
  requireSession: vi.fn(async () => ({ userId: "user-1" })),
}));
vi.mock("@maindeck/db", () => ({
  prisma: {
    printing: { findUnique: vi.fn() },
    deckCard: { findFirst: vi.fn(), create: vi.fn() },
  },
}));
vi.mock("@maindeck/lib/deck/wishlist-deck", () => ({
  getOrCreateWishlistDeck: vi.fn(async () => "wishlist-deck-1"),
}));

import { prisma } from "@maindeck/db";
import { setWishlist } from "../inventory";

it("rejects a wishlisted Printing that vanishes between the foil check and the cardId lookup", async () => {
  // First lookup (foil finishes) succeeds; second (cardId) returns null.
  vi.mocked(prisma.printing.findUnique)
    .mockResolvedValueOnce({ finishes: ["nonfoil", "foil"] } as never)
    .mockResolvedValueOnce(null);

  await expect(setWishlist(42, false, true)).rejects.toThrow(
    "Printing not found",
  );
  expect(prisma.deckCard.create).not.toHaveBeenCalled();
});
