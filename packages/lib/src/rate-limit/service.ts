import "server-only";
import { after } from "next/server";
import { logWarn } from "@maindeck/otel/logger";
import { deleteRateLimitsBefore, incrementRateLimit } from "./repo";

interface RateLimitResult {
  success: boolean;
  available: boolean;
  limit: number;
  remaining: number;
  resetSeconds: number;
}

const RETENTION_MS = 60 * 60 * 1000;

/**
 * Fixed-window rate limiter backed by Postgres.
 *
 * Fails open: if the database is unreachable, the request is allowed with
 * `available: false` and a warn line is logged. Rate limiting is a
 * defense-in-depth layer; an outage of the limiter must not 5xx the
 * underlying route.
 */
export async function rateLimit(
  key: string,
  limit: number,
  windowSeconds: number,
): Promise<RateLimitResult> {
  const nowMs = Date.now();
  const windowMs = windowSeconds * 1000;
  const windowStartMs = Math.floor(nowMs / windowMs) * windowMs;

  let count: number;
  try {
    count = await incrementRateLimit(key, windowStartMs, nowMs);
  } catch (err) {
    logWarn({ source: "rate-limit", key }, "rate limiter unavailable, failing open", err);
    return { success: true, available: false, limit, remaining: limit, resetSeconds: windowSeconds };
  }

  if (count === 1) {
    after(async () => {
      try {
        await deleteRateLimitsBefore(nowMs - RETENTION_MS);
      } catch (err) {
        logWarn({ source: "rate-limit", key }, "rate limit prune failed", err);
      }
    });
  }

  return {
    success: count <= limit,
    available: true,
    limit,
    remaining: Math.max(0, limit - count),
    resetSeconds: Math.max(0, Math.ceil((windowStartMs + windowMs - nowMs) / 1000)),
  };
}
