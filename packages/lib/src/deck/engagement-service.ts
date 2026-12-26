import "server-only";
import { Visibility } from "@maindeck/db/generated/prisma/enums";
import {
  createSavedDeck,
  deleteDeckLike,
  deleteSavedDeck,
  upsertDeckLike,
} from "./engagement-repo";
import { findDeckOwnerAndVisibility, findDeckVisibility } from "./repo";

async function assertDeckLikeable(deckId: string): Promise<void> {
  const deck = await findDeckVisibility(deckId);

  if (!deck) {
    throw new Error("Deck not found");
  }
  if (deck.visibility !== Visibility.PUBLIC) {
    throw new Error("Only public decks can be liked");
  }
}

export async function likeDeck(userId: string, deckId: string): Promise<void> {
  await assertDeckLikeable(deckId);
  await upsertDeckLike(userId, deckId);
}

export async function unlikeDeck(
  userId: string,
  deckId: string,
): Promise<void> {
  await assertDeckLikeable(deckId);
  await deleteDeckLike(userId, deckId);
}

export async function saveDeck(userId: string, deckId: string): Promise<void> {
  const deck = await findDeckOwnerAndVisibility(deckId);
  if (!deck) {
    throw new Error("Deck not found");
  }
  const isOwner = deck.userId === userId;
  if (deck.visibility === Visibility.PRIVATE && !isOwner) {
    throw new Error("Not authorized to save this deck");
  }

  await createSavedDeck(userId, deckId);
}

export async function unsaveDeck(
  userId: string,
  deckId: string,
): Promise<void> {
  await deleteSavedDeck(userId, deckId);
}
