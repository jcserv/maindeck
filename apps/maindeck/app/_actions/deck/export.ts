"use server";

import { requireDeckViewable } from "@maindeck/lib/auth/deck-access";
import { getDeckById } from "@maindeck/lib/deck/queries";
import { serializers } from "@maindeck/lib/deck/io/adapters/index";
import { toMaindeckJson } from "@maindeck/lib/deck/io/serialize";
import type { Zone } from "@maindeck/db/generated/prisma/enums";

interface ExportOptions {
  zones?: Zone[];
  categories?: string[];
}

export interface DeckExports {
  text: string;
  arena: string;
  json: string;
  availableZones: Zone[];
  availableCategories: string[];
}

export async function getDeckExports(
  deckId: string,
  options?: ExportOptions,
): Promise<DeckExports> {
  await requireDeckViewable(deckId);
  const deck = await getDeckById(deckId);
  if (!deck) {
    return {
      text: "",
      arena: "",
      json: "",
      availableZones: [],
      availableCategories: [],
    };
  }

  const availableZones = [...new Set(deck.cards.map((c) => c.zone))] as Zone[];
  const availableCategories = deck.categories.map((c) => c.name);

  const filteredCards =
    options?.zones || options?.categories
      ? deck.cards.filter((c) => {
          if (options.zones && !options.zones.includes(c.zone)) return false;
          // A card passes the category filter if ANY of its memberships is
          // selected; uncategorized cards always pass.
          if (
            c.zone === "MAINBOARD" &&
            options.categories &&
            c.categories.length > 0 &&
            !c.categories.some((name) => options.categories!.includes(name))
          )
            return false;
          return true;
        })
      : deck.cards;

  const filteredCategories =
    options?.categories
      ? deck.categories.filter((cat) => options.categories!.includes(cat.name))
      : deck.categories;

  const filtered = { ...deck, cards: filteredCards, categories: filteredCategories };

  const out: DeckExports = {
    text: "",
    arena: "",
    json: toMaindeckJson(filtered),
    availableZones,
    availableCategories,
  };
  for (const serializer of serializers) {
    out[serializer.id] = serializer.serialize(filtered);
  }
  return out;
}
