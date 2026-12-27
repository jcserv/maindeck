export const SENSITIVE_QUERY_PARAMS = ["token"];

const REDACTED = "REDACTED";

export function redactQueryParams(url: string, names: readonly string[]): string {
  const hashStart = url.indexOf("#");
  const beforeHash = hashStart === -1 ? url : url.slice(0, hashStart);
  const queryStart = beforeHash.indexOf("?");
  if (queryStart === -1) return url;

  const params = new URLSearchParams(beforeHash.slice(queryStart + 1));
  const present = names.filter((name) => params.has(name));
  if (present.length === 0) return url;

  for (const name of present) params.set(name, REDACTED);
  const hash = hashStart === -1 ? "" : url.slice(hashStart);
  return `${beforeHash.slice(0, queryStart)}?${params.toString()}${hash}`;
}
