import "server-only";
import {
  findPrintingCardId,
  findPrintingFinishes,
} from "@maindeck/lib/card/repo";
import {
  createDeckCard,
  deletePinnedDeckCards,
  findPinnedDeckCard,
} from "@maindeck/lib/deck/card-repo";
import {
  findLastCategoryOrder,
  upsertCategory,
} from "@maindeck/lib/deck/category-repo";
import {
  CATEGORY_NAME_MAX,
  normalizeCategory,
} from "@maindeck/lib/deck/constants";
import { findOwnedDeckName } from "@maindeck/lib/deck/repo";
import { getOrCreateWishlistDeck } from "@maindeck/lib/deck/wishlist-deck";
import { deleteHolding, upsertOwnedHolding } from "./repo";

async function assertPrintingSupportsFoil(
  printingId: number,
  isFoil: boolean,
): Promise<void> {
  const printing = await findPrintingFinishes(printingId);
  if (!printing) {
    throw new Error("Printing not found");
  }
  if (isFoil && !printing.finishes.includes("foil")) {
    throw new Error("This printing is not available in foil");
  }
}

export async function setHolding(
  userId: string,
  args: { printingId: number; isFoil: boolean; quantity: number },
): Promise<void> {
  await assertPrintingSupportsFoil(args.printingId, args.isFoil);

  const key = { userId, printingId: args.printingId, isFoil: args.isFoil };
  if (args.quantity === 0) {
    await deleteHolding(key);
  } else {
    await upsertOwnedHolding(key, args.quantity);
  }
}

/**
 * Resolve the category a freshly wishlisted card should land under: the name of
 * the deck it was wishlisted from. Returns `null` (uncategorized) when there is
 * no source deck, the source is the wishlist deck itself, the deck no longer
 * exists, or the deck is not owned by the session user — preserving the original
 * behavior for cards not tied to a deck.
 */
async function resolveWishlistCategory(
  sourceDeckId: string | undefined,
  wishlistDeckId: string,
  userId: string,
): Promise<string | null> {
  if (!sourceDeckId || sourceDeckId === wishlistDeckId) return null;
  const deck = await findOwnedDeckName(sourceDeckId, userId);
  return deck?.name ?? null;
}

export async function setWishlist(
  userId: string,
  args: {
    printingId: number;
    isFoil: boolean;
    on: boolean;
    sourceDeckId?: string | undefined;
  },
): Promise<{ wishlistDeckId: string }> {
  await assertPrintingSupportsFoil(args.printingId, args.isFoil);

  // The wishlist is a hidden kind=WISHLIST deck. The bookmark writes a pinned
  // DeckCard directly (addCardToDeck's "add" op is unpinned, so it can't carry
  // printingId/isFoil).
  const printing = await findPrintingCardId(args.printingId);
  if (!printing) throw new Error("Printing not found");

  const wishlistDeckId = await getOrCreateWishlistDeck(userId);
  const pin = {
    deckId: wishlistDeckId,
    cardId: printing.cardId,
    printingId: args.printingId,
    isFoil: args.isFoil,
  };

  if (args.on) {
    // Group the wishlisted card under a category named after the deck it was
    // wishlisted from, so the wishlist mirrors the user's decks. The wishlist
    // deck itself is excluded (no self-referential "Wishlist" category) and a
    // missing/deleted source deck falls back to uncategorized.
    const categoryName = await resolveWishlistCategory(
      args.sourceDeckId,
      wishlistDeckId,
      userId,
    );

    // Memberships need a DeckCategory row, so register the source deck's
    // name in the wishlist's category registry on first use.
    let categoryId: string | null = null;
    if (categoryName !== null) {
      // Deck names allow 100 chars but category names cap at 50 — truncate
      // so a long source-deck name can't violate the registry constraint.
      const normalized = normalizeCategory(categoryName).slice(
        0,
        CATEGORY_NAME_MAX,
      );
      if (normalized.length > 0) {
        const last = await findLastCategoryOrder(wishlistDeckId);
        const category = await upsertCategory({
          deckId: wishlistDeckId,
          name: normalized,
          sortOrder: (last?.sortOrder ?? -1) + 1,
        });
        categoryId = category.id;
      }
    }

    const existing = await findPinnedDeckCard(pin);
    if (!existing) {
      await createDeckCard({
        ...pin,
        zone: "MAINBOARD",
        quantity: 1,
        ...(categoryId !== null && {
          categoryLinks: {
            create: [{ deckCategoryId: categoryId, position: 0 }],
          },
        }),
      });
    }
  } else {
    await deletePinnedDeckCards(pin);
  }

  return { wishlistDeckId };
}
