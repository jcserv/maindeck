import { pipeline, Readable } from "node:stream";
import { createGunzip } from "node:zlib";
import { fetchWithRetry } from "@maindeck/utils/http";
import {
  type BulkManifestEntry,
  parseManifestEntries,
  parseScryfallCard,
} from "./parse";
import type { ScryfallCard } from "./types";

const USER_AGENT = "maindeck/0.1";
const SCRYFALL_BASE = "https://api.scryfall.com";
const BULK_DOWNLOAD_TIMEOUT_MS = 10 * 60_000;

export const SCRYFALL_REQUEST_DELAY_MS = 100;

export class ScryfallHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryAfter: number | Date | undefined,
  ) {
    super(message);
    this.name = "ScryfallHttpError";
  }
}

// Parse an HTTP `Retry-After` header value. Per RFC 7231 it's either a
// non-negative integer number of seconds, or an HTTP-date.
function parseRetryAfter(value: string | null): number | Date | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const date = new Date(trimmed);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function throwForStatus(label: string, res: Response): never {
  const { status } = res;
  throw new ScryfallHttpError(
    `${label}: ${status === 429 ? "429 rate limited" : status}`,
    status,
    parseRetryAfter(res.headers.get("retry-after")),
  );
}

export async function fetchBulkDataEntries(): Promise<BulkManifestEntry[]> {
  const res = await fetchWithRetry(`${SCRYFALL_BASE}/bulk-data`, {
    headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
  });
  if (!res.ok) throwForStatus("bulk-data manifest", res);
  return parseManifestEntries(await res.json());
}

export async function downloadBulkData(
  downloadUri: string,
): Promise<AsyncIterable<unknown>> {
  // Use a generous timeout to abort hung streams.
  const res = await fetch(downloadUri, {
    headers: { "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(BULK_DOWNLOAD_TIMEOUT_MS),
  });
  if (!res.ok) throwForStatus("bulk download", res);
  if (!res.body) {
    throw new ScryfallHttpError(
      `bulk download: ${res.status} (no body)`,
      res.status,
      undefined,
    );
  }

  const gunzip = createGunzip();
  gunzip.setEncoding("utf8");
  pipeline(Readable.fromWeb(res.body as never), gunzip, () => {});
  return jsonLines(gunzip);
}

async function* jsonLines(
  chunks: AsyncIterable<string>,
): AsyncGenerator<unknown> {
  let rest = "";
  for await (const chunk of chunks) {
    const lines = (rest + chunk).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) {
      if (line.trim() !== "") yield JSON.parse(line);
    }
  }
  if (rest.trim() !== "") yield JSON.parse(rest);
}

// Paginate a Scryfall `/cards/search` query with `unique=prints`, following
// `next_page` while `has_more`. A 404 means the query matched no cards — a
// valid empty result, not an error. ~100ms courtesy delay between pages keeps
// us within Scryfall's rate guidance.
export async function searchPrints(query: string): Promise<ScryfallCard[]> {
  const out: ScryfallCard[] = [];
  let url: string | undefined = `${SCRYFALL_BASE}/cards/search?q=${encodeURIComponent(
    query,
  )}&unique=prints`;
  let firstPage = true;
  while (url) {
    if (!firstPage) {
      await new Promise((r) => setTimeout(r, SCRYFALL_REQUEST_DELAY_MS));
    }
    firstPage = false;
    const res = await fetchWithRetry(url, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
    });
    // Scryfall returns 404 with an `object: "error"` body when a query matches
    // nothing — a legitimate empty result for a set we don't carry yet.
    if (res.status === 404) return out;
    if (!res.ok) throwForStatus(`scryfall search "${query}"`, res);
    const body = (await res.json()) as {
      data?: unknown[];
      has_more?: boolean;
      next_page?: string;
    };
    for (const raw of body.data ?? []) {
      const parsed = parseScryfallCard(raw);
      if (parsed) out.push(parsed);
    }
    url = body.has_more ? body.next_page : undefined;
  }
  return out;
}
