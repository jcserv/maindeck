import { type NextRequest } from "next/server";
import { rateLimit } from "@maindeck/client-redis/rate-limit";
import { parseOtlpKeyValues } from "@maindeck/utils/otlp";
import { getClientIp } from "@maindeck/utils/request";

const SIGNALS = new Set(["traces", "logs"]);
const MAX_BODY_BYTES = 1024 * 1024;
const RATE_LIMIT = 120;
const RATE_WINDOW_SECONDS = 60;
const UPSTREAM_TIMEOUT_MS = 5_000;
const FORWARDED_HEADERS = ["content-type", "content-encoding"];

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ signal: string }> },
) {
  const endpoint = process.env["OTEL_EXPORTER_OTLP_ENDPOINT"]?.trim();
  const { signal } = await params;
  if (!endpoint || !SIGNALS.has(signal)) {
    return new Response(null, { status: 404 });
  }

  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") {
    return new Response(null, { status: 403 });
  }

  const limit = await rateLimit(
    `otel:${getClientIp(request)}`,
    RATE_LIMIT,
    RATE_WINDOW_SECONDS,
  );
  if (!limit.success) {
    return new Response(null, {
      status: 429,
      headers: { "Retry-After": String(limit.resetSeconds) },
    });
  }

  if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) {
    return new Response(null, { status: 413 });
  }
  const body = await request.arrayBuffer();
  if (body.byteLength > MAX_BODY_BYTES) {
    return new Response(null, { status: 413 });
  }

  const headers = new Headers(
    parseOtlpKeyValues(process.env["OTEL_EXPORTER_OTLP_HEADERS"]),
  );
  for (const name of FORWARDED_HEADERS) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }

  try {
    const upstream = await fetch(
      `${endpoint.replace(/\/+$/, "")}/v1/${signal}`,
      {
        method: "POST",
        headers,
        body,
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      },
    );
    return new Response(null, { status: upstream.status });
  } catch {
    return new Response(null, { status: 502 });
  }
}
