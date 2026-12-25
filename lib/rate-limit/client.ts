import { Redis } from "@upstash/redis";

const REQUEST_TIMEOUT_MS = 1000;

let cachedClient: Redis | null = null;

export function isUpstashConfigured(): boolean {
  return Boolean(process.env["UPSTASH_KV_REST_API_URL"] && process.env["UPSTASH_KV_REST_API_TOKEN"]);
}

export function getRateLimitClient(): Redis | null {
  if (cachedClient) return cachedClient;
  const url = process.env["UPSTASH_KV_REST_API_URL"];
  const token = process.env["UPSTASH_KV_REST_API_TOKEN"];
  if (!url || !token) return null;
  cachedClient = new Redis({
    url,
    token,
    retry: false,
    signal: () => AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  return cachedClient;
}
