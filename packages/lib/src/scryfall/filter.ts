import type { ScryfallCard } from "@maindeck/adapter-scryfall/types";

// Denylist non-playable layouts. Scryfall adds new playable layouts (battle,
// case, class, etc.) without notice; an allowlist silently drops them. The
// shapes below have no place in a deckbuilder — tokens/emblems/schemes/planes
// aren't deckable, art_series is gallery data, vanguard is retired casual.
// Anything else flows through; if mapping fails (e.g. no image_uri), it's
// caught + logged in `scryfall/map.ts`.
const DENIED_LAYOUTS = new Set([
  "token",
  "double_faced_token",
  "emblem",
  "planar",
  "scheme",
  "vanguard",
  "art_series",
]);

// Language-agnostic playability guard: rejects non-deckable layouts and
// non-paper (digital-only) printings. Shared by the bulk path (via `filterCard`)
// and the JP collector-printing path, which carries `lang !== "en"` by design
// and so can't reuse `filterCard` directly.
export function isPaperPlayable(card: ScryfallCard): boolean {
  if (DENIED_LAYOUTS.has(card.layout)) return false;
  if (!card.games?.includes("paper")) return false;
  return true;
}

export function filterCard(card: ScryfallCard): boolean {
  return card.lang === "en" && isPaperPlayable(card);
}
