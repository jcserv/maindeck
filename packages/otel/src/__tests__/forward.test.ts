import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forwardOtlp } from "../forward";

const fetchMock = vi.fn<typeof fetch>();

function forward(headers: HeadersInit = {}) {
  return forwardOtlp({
    endpoint: "https://collector.test:4318/",
    signal: "traces",
    headers: new Headers(headers),
    body: new TextEncoder().encode("payload").buffer,
    timeoutMs: 5_000,
  });
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("OTEL_EXPORTER_OTLP_HEADERS", "authorization=Bearer%20secret");
  fetchMock.mockResolvedValue(new Response(null, { status: 200 }));
});

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("forwardOtlp", () => {
  it("posts the body to the signal path with the configured authorization header", async () => {
    await forward({
      "content-type": "application/json",
      "content-encoding": "gzip",
      cookie: "session=1",
    });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://collector.test:4318/v1/traces");
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toBe("Bearer secret");
    expect(headers.get("content-encoding")).toBe("gzip");
    expect(headers.get("content-type")).toBe("application/json");
    expect(headers.has("cookie")).toBe(false);
    expect(new TextDecoder().decode(init?.body as ArrayBuffer)).toBe("payload");
  });

  it("returns the collector's status and backoff hint, and releases its body", async () => {
    const upstream = new Response("slow down", {
      status: 429,
      headers: { "retry-after": "30" },
    });
    fetchMock.mockResolvedValue(upstream);

    await expect(forward()).resolves.toEqual({ status: 429, retryAfter: "30" });
    expect(upstream.body?.locked || upstream.bodyUsed).toBe(true);
  });

  it("rejects when a configured header name is not a valid HTTP header", async () => {
    vi.stubEnv("OTEL_EXPORTER_OTLP_HEADERS", "x team=a");
    await expect(forward()).rejects.toThrow(TypeError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
