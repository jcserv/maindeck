/** The deck id from an Archidekt deck URL, or `null` when `raw` is not one. */
export function parseArchidektDeckId(raw: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return null;
  }
  if (parsed.hostname.replace(/^www\./, "") !== "archidekt.com") return null;
  return parsed.pathname.match(/^\/decks\/(\d+)/)?.[1] ?? null;
}
