import "server-only";
import { notFound } from "next/navigation";
import {
  MoxfieldHttpError,
  MoxfieldUnavailableError,
  fetchMoxfieldDeck,
  type MoxfieldDeck,
} from "@maindeck/client-moxfield/client";
import { parseMoxfieldDeckId } from "@maindeck/client-moxfield/url";
import { type Format, type Zone } from "@maindeck/db/generated/prisma/enums";
import {
  EXTERNAL_DECK_FETCH_INIT,
  ExternalFetchError,
  type ExternalDeckRaw,
  type ExternalDeckSource,
} from "./types";

const FORMAT: Record<string, Format> = {
  commander: "COMMANDER",
  standard: "STANDARD",
  pioneer: "PIONEER",
  modern: "MODERN",
  legacy: "LEGACY",
  vintage: "VINTAGE",
  pauper: "PAUPER",
  oathbreaker: "OATHBREAKER",
  brawl: "BRAWL",
  historic: "HISTORIC",
  explorer: "EXPLORER",
  alchemy: "ALCHEMY",
  casual: "CASUAL",
};

const BOARD_ZONE: Record<string, Zone> = {
  mainboard: "MAINBOARD",
  commanders: "COMMANDER",
  sideboard: "SIDEBOARD",
  maybeboard: "CONSIDERING",
  companions: "SIDEBOARD",
  attractions: "MAINBOARD",
  stickers: "MAINBOARD",
};

export const moxfieldSource: ExternalDeckSource = {
  id: "moxfield",

  detect: (url) => parseMoxfieldDeckId(url) !== null,

  async fetch(url): Promise<ExternalDeckRaw> {
    const deckId = parseMoxfieldDeckId(url);
    if (!deckId) notFound();

    let deck: MoxfieldDeck;
    try {
      deck = await fetchMoxfieldDeck(deckId, EXTERNAL_DECK_FETCH_INIT);
    } catch (err) {
      if (err instanceof MoxfieldHttpError) {
        if (err.status === 401 || err.status === 403) {
          throw new ExternalFetchError(
            "Moxfield's API blocks server-side requests. Export your deck as text from Moxfield and paste it instead.",
          );
        }
        throw new ExternalFetchError(
          `Moxfield returned ${err.status}. Check that the deck is public.`,
        );
      }
      if (err instanceof MoxfieldUnavailableError) {
        throw new ExternalFetchError(
          "Could not reach Moxfield. Check that the deck is public and try again.",
        );
      }
      throw err;
    }

    const entries = [];
    for (const [board, zone] of Object.entries(BOARD_ZONE)) {
      for (const card of deck.boards[board] ?? []) {
        entries.push({ name: card.name, quantity: card.quantity, zone });
      }
    }

    return {
      name: deck.name ?? "Moxfield Deck",
      format: FORMAT[(deck.format ?? "").toLowerCase()] ?? "CASUAL",
      entries,
    };
  },
};
