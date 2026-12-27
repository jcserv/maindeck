export function parseOtlpKeyValues(raw: string | undefined): Record<string, string> {
  const pairs: Record<string, string> = {};
  for (const pair of (raw ?? "").split(",")) {
    const separator = pair.indexOf("=");
    if (separator < 1) continue;
    const key = pair.slice(0, separator).trim();
    if (!key) continue;
    pairs[key] = decode(pair.slice(separator + 1).trim());
  }
  return pairs;
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
