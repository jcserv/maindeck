import "server-only";

const ARCHIDEKT_API = "https://archidekt.com/api/decks";
const FETCH_TIMEOUT_MS = 10_000;

/** Timeout, network failure, or an unreadable body. */
export class ArchidektUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ArchidektUnavailableError";
  }
}

/** Archidekt answered with a non-2xx status. */
export class ArchidektHttpError extends Error {
  constructor(readonly status: number) {
    super(`Archidekt responded ${status}`);
    this.name = "ArchidektHttpError";
  }
}

interface ArchidektCard {
  name: string;
  quantity: number;
  categories: string[];
}

export interface ArchidektDeck {
  name: string | null;
  /** Archidekt's numeric `deckFormat` id. */
  formatId: number | null;
  cards: ArchidektCard[];
}

interface RawSlot {
  card?: { oracleCard?: { name?: unknown } };
  quantity?: unknown;
  categories?: unknown;
}

interface RawDeck {
  name?: unknown;
  deckFormat?: unknown;
  cards?: unknown;
}

function toCards(raw: unknown): ArchidektCard[] {
  if (!Array.isArray(raw)) return [];
  const cards: ArchidektCard[] = [];
  for (const slot of raw as RawSlot[]) {
    const name = slot?.card?.oracleCard?.name;
    if (typeof name !== "string" || !name) continue;
    cards.push({
      name,
      quantity: typeof slot.quantity === "number" ? slot.quantity : 1,
      categories: Array.isArray(slot.categories)
        ? slot.categories.filter((c): c is string => typeof c === "string")
        : [],
    });
  }
  return cards;
}

/**
 * Fetch a public Archidekt deck with a hard timeout. Slots without an oracle
 * card name are dropped. `init` is merged into the request so the caller owns
 * caching.
 */
export async function fetchArchidektDeck(
  deckId: string,
  init: RequestInit = {},
): Promise<ArchidektDeck> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(`${ARCHIDEKT_API}/${deckId}/`, {
      ...init,
      headers: { "User-Agent": "maindeck/1.0 (deck comparison)" },
      signal: controller.signal,
    });
    if (!res.ok) throw new ArchidektHttpError(res.status);
    const data = (await res.json()) as RawDeck;
    return {
      name: typeof data.name === "string" ? data.name : null,
      formatId: typeof data.deckFormat === "number" ? data.deckFormat : null,
      cards: toCards(data.cards),
    };
  } catch (err) {
    if (err instanceof ArchidektHttpError) throw err;
    const reason = (err as Error)?.name === "AbortError" ? "timeout" : "fetch failed";
    throw new ArchidektUnavailableError(`Archidekt ${reason} for deck ${deckId}`);
  } finally {
    clearTimeout(timer);
  }
}
