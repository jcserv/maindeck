export const SENSITIVE_URL_PARAMS = ["token"];

const REDACTED = "REDACTED";

function redactParams(encoded: string, names: readonly string[]): string {
  const params = new URLSearchParams(encoded);
  const present = names.filter((name) => params.has(name));
  if (present.length === 0) return encoded;
  for (const name of present) params.set(name, REDACTED);
  return params.toString();
}

export function redactUrlParams(url: string, names: readonly string[]): string {
  const hashStart = url.indexOf("#");
  const beforeHash = hashStart === -1 ? url : url.slice(0, hashStart);
  const queryStart = beforeHash.indexOf("?");
  const path = queryStart === -1 ? beforeHash : beforeHash.slice(0, queryStart);
  const query =
    queryStart === -1 ? "" : `?${redactParams(beforeHash.slice(queryStart + 1), names)}`;
  const hash = hashStart === -1 ? "" : `#${redactParams(url.slice(hashStart + 1), names)}`;
  return `${path}${query}${hash}`;
}
