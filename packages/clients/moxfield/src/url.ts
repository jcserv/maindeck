/** The deck id from a Moxfield deck URL, or `null` when `raw` is not one. */
export function parseMoxfieldDeckId(raw: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return null;
  }
  if (parsed.hostname.replace(/^www\./, "") !== "moxfield.com") return null;
  return parsed.pathname.match(/^\/decks\/([^/]+)/)?.[1] ?? null;
}
