import { afterEach, describe, expect, it, vi } from "vitest";
import {
  otelResourceAttributes,
  otelServiceName,
  otlpEndpoint,
  otlpHeaders,
} from "../env";

afterEach(() => vi.unstubAllEnvs());

describe("otlpEndpoint", () => {
  it("treats a blank endpoint as unset", () => {
    vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", "  ");
    expect(otlpEndpoint()).toBeUndefined();
  });

  it("trims the configured endpoint", () => {
    vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", " https://collector.test:4318 ");
    expect(otlpEndpoint()).toBe("https://collector.test:4318");
  });
});

describe("otlpHeaders", () => {
  it("percent-decodes a header value the way the SDK exporters do", () => {
    vi.stubEnv("OTEL_EXPORTER_OTLP_HEADERS", "authorization=Bearer%20abc==, x-team=deck");
    expect(otlpHeaders()).toEqual({
      authorization: "Bearer abc==",
      "x-team": "deck",
    });
  });

  it("returns no headers when the variable is unset", () => {
    vi.stubEnv("OTEL_EXPORTER_OTLP_HEADERS", undefined);
    expect(otlpHeaders()).toEqual({});
  });
});

describe("otelResourceAttributes", () => {
  it("reads the attribute pairs", () => {
    vi.stubEnv("OTEL_RESOURCE_ATTRIBUTES", "deployment.environment=development");
    expect(otelResourceAttributes()).toEqual({
      "deployment.environment": "development",
    });
  });
});

describe("otelServiceName", () => {
  it("falls back when the service name is unset or blank", () => {
    vi.stubEnv("OTEL_SERVICE_NAME", " ");
    expect(otelServiceName("maindeck")).toBe("maindeck");
  });

  it("prefers the configured service name", () => {
    vi.stubEnv("OTEL_SERVICE_NAME", "deck-preview");
    expect(otelServiceName("maindeck")).toBe("deck-preview");
  });
});
