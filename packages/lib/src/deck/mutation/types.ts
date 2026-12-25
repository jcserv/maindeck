import type { Format, Zone } from "@maindeck/db/generated/prisma/enums";
import type { Legalities } from "@maindeck/lib/card/types-meta";

export type LegalityIssue =
  | { kind: "deck_size"; expected: number; actual: number }
  | { kind: "no_commander" }
  | { kind: "sideboard_size"; expected: number; actual: number }
  | { kind: "card_banned"; cardName: string }
  | { kind: "card_restricted"; cardName: string }
  | { kind: "card_not_legal"; cardName: string }
  | { kind: "singleton_violation"; cardName: string; quantity: number }
  | { kind: "color_identity_violation"; cardName: string; offending: string[] }
  | { kind: "companion_violation"; cardName: string; reason: string }
  | { kind: "category_zone_mismatch" }
  | { kind: "unknown_category"; category: string }
  | { kind: "duplicate_category"; category: string };

export type PlannedChange =
  | {
      op: "add";
      cardId: number;
      quantity: number;
      zone: Zone;
      /** Ordered category memberships; `[0]` is the primary. */
      categories: string[];
      printingId?: number | null;
      isFoil?: boolean;
    }
  | { op: "remove"; deckCardId: string }
  | { op: "update"; deckCardId: string; quantity: number }
  | {
      op: "move";
      deckCardId: string;
      zone: Zone;
      /** Ordered category memberships; `[0]` is the primary. */
      categories: string[];
    }
  | {
      /**
       * Replace a row's memberships wholesale, addressed by `(cardId, zone)`
       * instead of `deckCardId` — used by revision revert, which only knows
       * the delta key. No-op when no row matches.
       */
      op: "setCategories";
      cardId: number;
      zone: Zone;
      /** Ordered category memberships; `[0]` is the primary. */
      categories: string[];
    };

export type SnapshotCard = {
  id: string;
  cardId: number;
  cardName: string;
  zone: Zone;
  /** Ordered category memberships; `[0]` is the primary. */
  categories: string[];
  quantity: number;
  typeLine: string | null;
  colorIdentity: string[];
  legalities: Legalities;
  printingId: number | null;
  isFoil: boolean;
  isNew?: boolean;
  /** Companion-restriction inputs; optional so non-deck snapshots can omit them. */
  cmc?: number | null;
  manaCost?: string | null;
  oracleText?: string | null;
};

export type DeckSnapshot = {
  deckId: string;
  format: Format;
  cards: SnapshotCard[];
  categoryNames: string[];
  cardMeta: Map<
    number,
    {
      name: string;
      typeLine: string | null;
      colorIdentity: string[];
      legalities: Legalities;
    }
  >;
};
