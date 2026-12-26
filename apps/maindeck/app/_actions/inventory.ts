"use server";

import { z } from "zod";
import { requireSession } from "@maindeck/lib/auth/session";
import { withActionLogging } from "@maindeck/utils/telemetry";
import {
  deckTag,
  invalidateTags,
  viewerHoldingsTag,
} from "@maindeck/lib/deck/cache-tags";
import {
  setHolding as setHoldingForUser,
  setWishlist as setWishlistForUser,
} from "@maindeck/lib/inventory/service";

const setHoldingSchema = z.object({
  printingId: z.number().int().positive(),
  isFoil: z.boolean(),
  quantity: z.number().int().min(0),
});

const setWishlistSchema = z.object({
  printingId: z.number().int().positive(),
  isFoil: z.boolean(),
  on: z.boolean(),
  sourceDeckId: z.string().min(1).optional(),
});

export const setHolding = withActionLogging(
  "inventory.setHolding",
  async (
    printingId: number,
    isFoil: boolean,
    quantity: number,
  ): Promise<void> => {
    const args = setHoldingSchema.parse({ printingId, isFoil, quantity });
    const session = await requireSession();
    await setHoldingForUser(session.userId, args);

    invalidateTags([viewerHoldingsTag(session.userId)]);
  },
);

export const setWishlist = withActionLogging(
  "inventory.setWishlist",
  async (
    printingId: number,
    isFoil: boolean,
    on: boolean,
    sourceDeckId?: string,
  ): Promise<void> => {
    const args = setWishlistSchema.parse({
      printingId,
      isFoil,
      on,
      sourceDeckId,
    });
    const session = await requireSession();
    const { wishlistDeckId } = await setWishlistForUser(session.userId, args);

    invalidateTags([
      deckTag(wishlistDeckId),
      viewerHoldingsTag(session.userId),
    ]);
  },
);
