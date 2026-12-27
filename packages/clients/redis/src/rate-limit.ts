import { getRateLimitClient } from "./client";
import { logWarn } from "@maindeck/otel/logger";

interface RateLimitResult {
  success: boolean;
  available: boolean;
  limit: number;
  remaining: number;
  resetSeconds: number;
}

/**
 * Fixed-window IP rate limiter backed by Upstash Redis.
 *
 * Fails open: if Redis is unreachable or env is unset, the request is allowed
 * and a warn line is logged. Rate limiting is a defense-in-depth layer; an
 * outage of the limiter must not 5xx the underlying route.
 */
export async function rateLimit(
  key: string,
  limit: number,
  windowSeconds: number,
): Promise<RateLimitResult> {
  const client = getRateLimitClient();
  if (!client) {
    return { success: true, available: false, limit, remaining: limit, resetSeconds: windowSeconds };
  }

  const windowIndex = Math.floor(Date.now() / 1000 / windowSeconds);
  const bucket = `ratelimit:${key}:${windowIndex}`;

  try {
    const pipeline = client.pipeline();
    pipeline.incr(bucket);
    pipeline.expire(bucket, windowSeconds);
    const [count] = (await pipeline.exec()) as [number, number];

    const resetAt = (windowIndex + 1) * windowSeconds;
    return {
      success: count <= limit,
      available: true,
      limit,
      remaining: Math.max(0, limit - count),
      resetSeconds: Math.max(0, resetAt - Math.floor(Date.now() / 1000)),
    };
  } catch (err) {
    logWarn({ source: "rate-limit", key }, "rate limiter unavailable, failing open", err);
    return { success: true, available: false, limit, remaining: limit, resetSeconds: windowSeconds };
  }
}
