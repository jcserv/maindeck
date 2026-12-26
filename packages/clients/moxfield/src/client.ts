import "server-only";

const MOXFIELD_API = "https://api2.moxfield.com/v3/decks/all";
const FETCH_TIMEOUT_MS = 10_000;

/** Timeout, network failure, or an unreadable body. */
export class MoxfieldUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MoxfieldUnavailableError";
  }
}

/** Moxfield answered with a non-2xx status. */
export class MoxfieldHttpError extends Error {
  constructor(readonly status: number) {
    super(`Moxfield responded ${status}`);
    this.name = "MoxfieldHttpError";
  }
}

interface MoxfieldCard {
  name: string;
  quantity: number;
}

export interface MoxfieldDeck {
  name: string | null;
  format: string | null;
  /** Cards keyed by Moxfield board name (`mainboard`, `commanders`, ...). */
  boards: Record<string, MoxfieldCard[]>;
}

interface RawEntry {
  card?: { name?: unknown };
  quantity?: unknown;
}

interface RawDeck {
  name?: unknown;
  format?: unknown;
  boards?: unknown;
}

function toBoards(raw: unknown): Record<string, MoxfieldCard[]> {
  const boards: Record<string, MoxfieldCard[]> = {};
  if (typeof raw !== "object" || raw === null) return boards;
  for (const [board, value] of Object.entries(raw)) {
    const entries = (value as { cards?: unknown } | null)?.cards;
    if (typeof entries !== "object" || entries === null) continue;
    const cards: MoxfieldCard[] = [];
    for (const entry of Object.values(entries) as RawEntry[]) {
      const name = entry?.card?.name;
      if (typeof name !== "string" || !name) continue;
      cards.push({
        name,
        quantity: typeof entry.quantity === "number" ? entry.quantity : 1,
      });
    }
    boards[board] = cards;
  }
  return boards;
}

/**
 * Fetch a public Moxfield deck with a hard timeout. Entries without a card
 * name are dropped. `init` is merged into the request so the caller owns
 * caching.
 */
export async function fetchMoxfieldDeck(
  deckId: string,
  init: RequestInit = {},
): Promise<MoxfieldDeck> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(`${MOXFIELD_API}/${deckId}`, {
      ...init,
      headers: { "User-Agent": "maindeck/1.0 (deck comparison)" },
      signal: controller.signal,
    });
    if (!res.ok) throw new MoxfieldHttpError(res.status);
    const data = (await res.json()) as RawDeck;
    return {
      name: typeof data.name === "string" ? data.name : null,
      format: typeof data.format === "string" ? data.format : null,
      boards: toBoards(data.boards),
    };
  } catch (err) {
    if (err instanceof MoxfieldHttpError) throw err;
    const reason = (err as Error)?.name === "AbortError" ? "timeout" : "fetch failed";
    throw new MoxfieldUnavailableError(`Moxfield ${reason} for deck ${deckId}`);
  } finally {
    clearTimeout(timer);
  }
}
