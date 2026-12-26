import "server-only";
import { cacheLife, cacheTag } from "next/cache";
import {
  EdhrecUnavailableError,
  type EdhrecPage,
  extractRankedNames,
  fetchEdhrecPage,
} from "@maindeck/adapter-edhrec/client";
import { findCardsByNames, type CardSearchResult } from "@maindeck/lib/search/card-search";
import { logWarn } from "@maindeck/utils/telemetry";

/** Cap how many suggestion names we forward to the DB lookup. */
const MAX_SUGGESTIONS = 400;

/** A single EDHREC suggestion mapped to a local **Card**, carrying its ranking. */
interface EdhrecSuggestion extends CardSearchResult {
  /** EDHREC synergy score for this card under the commander (higher = more on-theme). */
  synergy: number;
  /** Number of decks EDHREC sampled that run the card. */
  inclusion: number;
}

/**
 * Suggested cards for a commander, mapped to local **Card** rows in EDHREC's
 * ranking order. Cached so a single upstream fetch serves many viewers and a
 * cooperating commander page never re-fetches within the cache window. Names
 * with no local row are dropped. Throws `EdhrecUnavailableError` on upstream
 * failure so the route can translate it to a 502 without caching the miss.
 */
export async function getEdhrecSuggestions(
  slug: string,
): Promise<EdhrecSuggestion[]> {
  "use cache";
  cacheLife("hours");
  cacheTag("edhrec", `edhrec:${slug}`);

  let page: EdhrecPage;
  try {
    page = await fetchEdhrecPage(slug);
  } catch (err) {
    logWarn({ source: "edhrec", slug }, "EDHREC fetch failed", err);
    throw err;
  }

  const ranked = extractRankedNames(page, MAX_SUGGESTIONS);
  if (ranked === null) {
    const err = new EdhrecUnavailableError(
      `EDHREC returned a payload with no cardlists for ${slug}`,
    );
    logWarn({ source: "edhrec", slug }, "EDHREC payload malformed", err);
    throw err;
  }
  if (ranked.length === 0) return [];

  const cards = await findCardsByNames(ranked.map((r) => r.name));
  const meta = new Map<string, (typeof ranked)[number]>();
  for (const r of ranked) {
    meta.set(r.name.toLowerCase(), r);
    const front = r.name.split(" // ")[0]?.toLowerCase();
    if (front && !meta.has(front)) meta.set(front, r);
  }

  return cards.map((card) => {
    /* v8 ignore next -- String.split always returns a non-empty array */
    const front = (card.name.split(" // ")[0] ?? card.name).toLowerCase();
    const m = meta.get(card.name.toLowerCase()) ?? meta.get(front);
    return { ...card, synergy: m?.synergy ?? 0, inclusion: m?.inclusion ?? 0 };
  });
}
