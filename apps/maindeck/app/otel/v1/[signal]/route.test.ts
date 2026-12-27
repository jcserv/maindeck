import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@maindeck/client-redis/rate-limit", () => ({ rateLimit: vi.fn() }));
vi.mock("@maindeck/utils/request", () => ({ getClientIp: vi.fn(() => "1.2.3.4") }));

import { POST } from "./route";
import { rateLimit } from "@maindeck/client-redis/rate-limit";

const rateLimitMock = vi.mocked(rateLimit);
const fetchMock = vi.fn<typeof fetch>();

function post(signal: string, init: { body?: BodyInit; headers?: HeadersInit } = {}) {
  const request = new NextRequest(`http://localhost/otel/v1/${signal}`, {
    method: "POST",
    body: init.body ?? "{}",
    headers: { "content-type": "application/json", ...init.headers },
    duplex: "half",
  });
  return POST(request, { params: Promise.resolve({ signal }) });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", "https://collector.test:4318/");
  vi.stubEnv("OTEL_EXPORTER_OTLP_HEADERS", "authorization=Bearer%20secret");
  rateLimitMock.mockResolvedValue({
    success: true,
    available: true,
    limit: 120,
    remaining: 119,
    resetSeconds: 60,
  });
  fetchMock.mockResolvedValue(new Response(null, { status: 200 }));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("POST /otel/v1/[signal]", () => {
  it("forwards the body to the collector with the server-side authorization header", async () => {
    const res = await post("traces", {
      body: "payload",
      headers: { "content-encoding": "gzip", cookie: "session=1" },
    });

    expect(res.status).toBe(200);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://collector.test:4318/v1/traces");
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toBe("Bearer secret");
    expect(headers.get("content-encoding")).toBe("gzip");
    expect(headers.get("content-type")).toBe("application/json");
    expect(headers.has("cookie")).toBe(false);
    expect(new TextDecoder().decode(init?.body as ArrayBuffer)).toBe("payload");
  });

  it("passes the collector's status back to the browser", async () => {
    fetchMock.mockResolvedValue(new Response("denied", { status: 401 }));
    expect((await post("logs")).status).toBe(401);
  });

  it("answers 404 without calling out when no collector endpoint is configured", async () => {
    vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", "");
    expect((await post("traces")).status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("answers 404 for a signal the browser SDK does not send", async () => {
    expect((await post("metrics")).status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a cross-site request", async () => {
    const res = await post("traces", { headers: { "sec-fetch-site": "cross-site" } });
    expect(res.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("answers 429 when the client is over the rate limit", async () => {
    rateLimitMock.mockResolvedValue({
      success: false,
      available: true,
      limit: 120,
      remaining: 0,
      resetSeconds: 7,
    });
    const res = await post("traces");
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("7");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("answers 429 when every client together is over the global ceiling", async () => {
    rateLimitMock.mockImplementation(async (key, limit) => ({
      success: key !== "otel:global",
      available: true,
      limit,
      remaining: 0,
      resetSeconds: 11,
    }));
    const res = await post("traces");
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("11");
    expect(rateLimitMock).toHaveBeenCalledWith("otel:1.2.3.4", 120, 60);
    expect(rateLimitMock).toHaveBeenCalledWith("otel:global", 1200, 60);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("answers 503 without calling out when the rate limiter is unavailable", async () => {
    rateLimitMock.mockResolvedValue({
      success: true,
      available: false,
      limit: 120,
      remaining: 120,
      resetSeconds: 60,
    });
    expect((await post("traces")).status).toBe(503);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a declared Content-Length over the size cap without reading the body", async () => {
    const res = await post("logs", {
      headers: { "content-length": String(1024 * 1024 + 1) },
    });
    expect(res.status).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a body over the size cap even when Content-Length understates it", async () => {
    const res = await post("logs", { body: "x".repeat(1024 * 1024 + 1) });
    expect(res.status).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("stops reading a body with no Content-Length once it passes the size cap", async () => {
    const chunk = new Uint8Array(256 * 1024);
    let chunksRead = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          chunksRead += 1;
          if (chunksRead > 16) controller.close();
          else controller.enqueue(chunk);
        },
      },
      { highWaterMark: 0 },
    );

    const res = await post("logs", { body });

    expect(res.status).toBe(413);
    expect(chunksRead).toBe(5);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("forwards a streamed body that fits the size cap", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("pay"));
        controller.enqueue(new TextEncoder().encode("load"));
        controller.close();
      },
    });

    expect((await post("logs", { body })).status).toBe(200);
    const [, init] = fetchMock.mock.calls[0]!;
    expect(new TextDecoder().decode(init?.body as ArrayBuffer)).toBe("payload");
  });

  it("forwards an empty payload for a request with no body", async () => {
    const request = new NextRequest("http://localhost/otel/v1/logs", {
      method: "POST",
      headers: { "content-type": "application/json" },
    });

    const res = await POST(request, { params: Promise.resolve({ signal: "logs" }) });

    expect(res.status).toBe(200);
    const [, init] = fetchMock.mock.calls[0]!;
    expect((init?.body as ArrayBuffer).byteLength).toBe(0);
  });

  it("passes the collector's Retry-After back to the browser", async () => {
    fetchMock.mockResolvedValue(
      new Response(null, { status: 429, headers: { "retry-after": "30" } }),
    );
    const res = await post("traces");
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("30");
  });

  it("answers 502 when a configured collector header is malformed", async () => {
    vi.stubEnv("OTEL_EXPORTER_OTLP_HEADERS", "x team=a");
    expect((await post("traces")).status).toBe(502);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("answers 502 when the collector cannot be reached", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    expect((await post("traces")).status).toBe(502);
  });
});
