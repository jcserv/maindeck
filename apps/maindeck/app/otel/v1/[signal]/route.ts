import { type NextRequest } from "next/server";
import { rateLimit } from "@maindeck/client-redis/rate-limit";
import { otlpEndpoint } from "@maindeck/otel/env";
import { forwardOtlp } from "@maindeck/otel/forward";
import { getClientIp } from "@maindeck/utils/request";

const SIGNALS = new Set(["traces", "logs"]);
const MAX_BODY_BYTES = 1024 * 1024;
const CLIENT_RATE_LIMIT = 120;
const GLOBAL_RATE_LIMIT = 1200;
const RATE_WINDOW_SECONDS = 60;
const UPSTREAM_TIMEOUT_MS = 5_000;

async function checkRateLimit(key: string, limit: number): Promise<Response | null> {
  const result = await rateLimit(`otel:${key}`, limit, RATE_WINDOW_SECONDS);
  if (!result.available) return new Response(null, { status: 503 });
  if (!result.success) {
    return new Response(null, {
      status: 429,
      headers: { "Retry-After": String(result.resetSeconds) },
    });
  }
  return null;
}

async function readBody(request: Request, maxBytes: number): Promise<ArrayBuffer | null> {
  if (!request.body) return new ArrayBuffer(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body.buffer;
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ signal: string }> },
) {
  const endpoint = otlpEndpoint();
  const { signal } = await params;
  if (!endpoint || !SIGNALS.has(signal)) {
    return new Response(null, { status: 404 });
  }

  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") {
    return new Response(null, { status: 403 });
  }

  const limited =
    (await checkRateLimit(getClientIp(request), CLIENT_RATE_LIMIT)) ??
    (await checkRateLimit("global", GLOBAL_RATE_LIMIT));
  if (limited) return limited;

  if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) {
    return new Response(null, { status: 413 });
  }
  const body = await readBody(request, MAX_BODY_BYTES);
  if (!body) {
    return new Response(null, { status: 413 });
  }

  try {
    const upstream = await forwardOtlp({
      endpoint,
      signal,
      headers: request.headers,
      body,
      timeoutMs: UPSTREAM_TIMEOUT_MS,
    });
    return new Response(null, {
      status: upstream.status,
      headers: upstream.retryAfter ? { "Retry-After": upstream.retryAfter } : {},
    });
  } catch {
    return new Response(null, { status: 502 });
  }
}
