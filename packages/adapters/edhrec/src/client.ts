import "server-only";

const EDHREC_BASE = "https://json.edhrec.com/pages/commanders";

/** Abort the upstream fetch after this long so a slow EDHREC never stalls a request. */
const FETCH_TIMEOUT_MS = 4_000;

/** Distinguishes upstream/timeout failures from a genuinely empty result. */
export class EdhrecUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EdhrecUnavailableError";
  }
}

interface RawCardview {
  name?: unknown;
  synergy?: unknown;
  inclusion?: unknown;
}

interface RawCardlist {
  cardviews?: unknown;
}

export interface EdhrecPage {
  container?: { json_dict?: { cardlists?: unknown } };
}

interface RankedName {
  name: string;
  synergy: number;
  inclusion: number;
}

function toNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/**
 * Flatten an EDHREC page's `cardlists` into a deduped, ranking-bearing name list.
 * The first occurrence of a name wins (EDHREC lists the most relevant buckets
 * first), so synergy/inclusion reflect the most prominent placement. Returns
 * `null` when the page has no `cardlists` array at all — a degraded/malformed
 * payload the caller must treat as an upstream failure rather than an empty
 * commander, so the cache never memoizes the miss.
 */
export function extractRankedNames(
  page: EdhrecPage,
  limit: number,
): RankedName[] | null {
  const cardlists = page.container?.json_dict?.cardlists;
  if (!Array.isArray(cardlists)) return null;

  const seen = new Set<string>();
  const ranked: RankedName[] = [];
  for (const list of cardlists as RawCardlist[]) {
    const cardviews = list?.cardviews;
    if (!Array.isArray(cardviews)) continue;
    for (const cv of cardviews as RawCardview[]) {
      const name = typeof cv?.name === "string" ? cv.name.trim() : "";
      if (!name) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      ranked.push({
        name,
        synergy: toNumber(cv.synergy),
        inclusion: toNumber(cv.inclusion),
      });
      if (ranked.length >= limit) return ranked;
    }
  }
  return ranked;
}

/**
 * Fetch the raw EDHREC commander page JSON with a hard timeout. Throws
 * `EdhrecUnavailableError` on timeout, network failure, or non-2xx (including
 * 404 for an unknown commander) so callers can render an error state rather than
 * blocking. Network-only; the parsing lives in `extractRankedNames`.
 */
export async function fetchEdhrecPage(slug: string): Promise<EdhrecPage> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(`${EDHREC_BASE}/${slug}.json`, {
      signal: controller.signal,
      headers: { accept: "application/json" },
    });
    if (!res.ok) {
      throw new EdhrecUnavailableError(`EDHREC responded ${res.status} for ${slug}`);
    }
    return (await res.json()) as EdhrecPage;
  } catch (err) {
    if (err instanceof EdhrecUnavailableError) throw err;
    const reason = (err as Error)?.name === "AbortError" ? "timeout" : "fetch failed";
    throw new EdhrecUnavailableError(`EDHREC ${reason} for ${slug}`);
  } finally {
    clearTimeout(timer);
  }
}
