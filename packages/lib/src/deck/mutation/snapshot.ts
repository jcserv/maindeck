import "server-only";
import { findCardLegalityMeta } from "@maindeck/lib/card/repo";
import type { DbClient } from "@maindeck/lib/db/repo";
import { findDeckForSnapshot } from "@maindeck/lib/deck/repo";
import type { Legalities } from "@maindeck/lib/card/types-meta";
import type {
  DeckSnapshot,
  PlannedChange,
  SnapshotCard,
} from "./types";

import { buildCardMeta, snapshotFromCards } from "./snapshot-pure";

export { snapshotFromCards };

type CardMetaRow = {
  id: number;
  name: string;
  typeLine: string | null;
  colorIdentity: string[];
  legalities: unknown;
};

export async function loadSnapshotForDeck(
  deckId: string,
  changes: readonly PlannedChange[] = [],
  tx?: DbClient,
): Promise<DeckSnapshot> {
  const deck = await findDeckForSnapshot(deckId, tx);

  if (!deck) {
    throw new Error("Deck not found");
  }

  const newCardIds = new Set<number>();
  for (const change of changes) {
    if (change.op === "add") newCardIds.add(change.cardId);
  }
  for (const dc of deck.cards) newCardIds.delete(dc.cardId);

  let extraMeta: CardMetaRow[] = [];
  if (newCardIds.size > 0) {
    extraMeta = (await findCardLegalityMeta(
      [...newCardIds],
      tx,
    )) as CardMetaRow[];
  }

  const cardMeta = buildCardMeta(
    deck.cards.map((dc) => ({
      cardId: dc.cardId,
      name: dc.card.name,
      typeLine: dc.card.typeLine,
      colorIdentity: dc.card.colorIdentity,
      legalities: dc.card.legalities as Legalities | null,
    })),
    extraMeta.map((m) => ({
      cardId: m.id,
      name: m.name,
      typeLine: m.typeLine,
      colorIdentity: m.colorIdentity,
      legalities: m.legalities as Legalities | null,
    })),
  );

  const cards: SnapshotCard[] = deck.cards.map((dc) => ({
    id: dc.id,
    cardId: dc.cardId,
    cardName: dc.card.name,
    zone: dc.zone,
    categories: dc.categoryLinks.map((l) => l.deckCategory.name),
    quantity: dc.quantity,
    typeLine: dc.card.typeLine,
    colorIdentity: dc.card.colorIdentity,
    legalities: (dc.card.legalities as Legalities) ?? {},
    printingId: dc.printingId ?? null,
    isFoil: dc.isFoil,
  }));

  return {
    deckId: deck.id,
    format: deck.format,
    cards,
    categoryNames: deck.categories.map((c) => c.name),
    cardMeta,
  };
}
