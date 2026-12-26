import "server-only";
import { notFound } from "next/navigation";
import {
  ArchidektHttpError,
  ArchidektUnavailableError,
  fetchArchidektDeck,
  type ArchidektDeck,
} from "@maindeck/client-archidekt/client";
import { parseArchidektDeckId } from "@maindeck/client-archidekt/url";
import { type Format, type Zone } from "@maindeck/db/generated/prisma/enums";
import {
  EXTERNAL_DECK_FETCH_INIT,
  ExternalFetchError,
  type ExternalDeckRaw,
  type ExternalDeckSource,
} from "./types";

const FORMAT: Record<number, Format> = {
  1: "STANDARD",
  2: "MODERN",
  3: "COMMANDER",
  4: "LEGACY",
  5: "VINTAGE",
  6: "PAUPER",
  7: "CASUAL",
  8: "HISTORIC",
  11: "OATHBREAKER",
};

// Archidekt encodes zone via category strings. Any unrecognised category
// defaults to MAINBOARD — user-defined labels like "Ramp" or "Removal" fall
// through correctly.
const CATEGORY_ZONE: Record<string, Zone> = {
  commander: "COMMANDER",
  mainboard: "MAINBOARD",
  sideboard: "SIDEBOARD",
  maybeboard: "CONSIDERING",
};

function zoneFor(categories: readonly string[]): Zone {
  for (const category of categories) {
    const zone = CATEGORY_ZONE[category.toLowerCase()];
    if (zone) return zone;
  }
  return "MAINBOARD";
}

export const archidektSource: ExternalDeckSource = {
  id: "archidekt",

  detect: (url) => parseArchidektDeckId(url) !== null,

  async fetch(url): Promise<ExternalDeckRaw> {
    const deckId = parseArchidektDeckId(url);
    if (!deckId) notFound();

    let deck: ArchidektDeck;
    try {
      deck = await fetchArchidektDeck(deckId, EXTERNAL_DECK_FETCH_INIT);
    } catch (err) {
      if (err instanceof ArchidektHttpError) {
        throw new ExternalFetchError(
          `Archidekt returned ${err.status}. Check that the deck is public.`,
        );
      }
      if (err instanceof ArchidektUnavailableError) {
        throw new ExternalFetchError(
          "Could not reach Archidekt. Check that the deck is public and try again.",
        );
      }
      throw err;
    }

    return {
      name: deck.name ?? "Archidekt Deck",
      format: (deck.formatId !== null && FORMAT[deck.formatId]) || "CASUAL",
      entries: deck.cards.map((card) => ({
        name: card.name,
        quantity: card.quantity,
        zone: zoneFor(card.categories),
      })),
    };
  },
};
