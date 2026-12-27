import { arenaAdapter } from "./adapters/arena";
import { textAdapter } from "./adapters/text";
import { ZONE_ORDER } from "./adapters/_shared";
import type { MaindeckJson } from "./adapters/json";
import type { DeckWithCards } from "./adapters/types";

export function toPlainText(deck: DeckWithCards): string {
  return textAdapter.serialize(deck);
}

export function toArena(deck: DeckWithCards): string {
  return arenaAdapter.serialize(deck);
}

export function stripCommentHeaders(text: string): string {
  return text
    .split("\n")
    .filter((line) => !/^\s*\/\//.test(line))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

type JsonCard = MaindeckJson["cards"][number];

export function toMaindeckJson(deck: DeckWithCards): string {
  const cards: JsonCard[] = deck.cards
    .map((dc): JsonCard => ({
      name: dc.card.name,
      quantity: dc.quantity,
      zone: dc.zone,
      categories: dc.categories,
      ...(dc.printing?.setCode !== undefined && { set: dc.printing.setCode.toUpperCase() }),
      ...(dc.printing?.collectorNumber !== undefined && { collectorNumber: dc.printing.collectorNumber }),
      isFoil: dc.isFoil,
      ...(dc.printingId != null && { printingId: dc.printingId }),
    }))
    .sort((a, b) => {
      const zoneDiff = ZONE_ORDER.indexOf(a.zone) - ZONE_ORDER.indexOf(b.zone);
      if (zoneDiff !== 0) return zoneDiff;
      return a.name.localeCompare(b.name);
    });

  const sortedCategories = [...deck.categories]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((c) => ({ name: c.name, sortOrder: c.sortOrder }));

  const payload: MaindeckJson = {
    name: deck.name,
    format: deck.format,
    visibility: deck.visibility,
    description: deck.description ?? null,
    cards,
    categories: sortedCategories,
  };

  return JSON.stringify(payload, null, 2);
}
