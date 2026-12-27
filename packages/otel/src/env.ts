import { parseKeyPairsIntoRecord } from "@opentelemetry/core";

export function otlpEndpoint(): string | undefined {
  return process.env["OTEL_EXPORTER_OTLP_ENDPOINT"]?.trim() || undefined;
}

export function otlpHeaders(): Record<string, string> {
  return parseKeyPairsIntoRecord(process.env["OTEL_EXPORTER_OTLP_HEADERS"]);
}

export function otelResourceAttributes(): Record<string, string> {
  return parseKeyPairsIntoRecord(process.env["OTEL_RESOURCE_ATTRIBUTES"]);
}

export function otelServiceName(fallback: string): string {
  return process.env["OTEL_SERVICE_NAME"]?.trim() || fallback;
}
