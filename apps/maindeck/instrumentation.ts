import { otlpEndpoint } from "@maindeck/otel/env";
import { SENSITIVE_QUERY_PARAMS } from "@maindeck/otel/redact";

export async function register() {
  if (process.env["NEXT_RUNTIME"] !== "nodejs") return;
  if (!otlpEndpoint()) return;

  const { startNodeTelemetry } = await import("@maindeck/client-clickstack/node");
  startNodeTelemetry({
    serviceName: "maindeck",
    ignoreIncomingPathPrefixes: ["/_next/static/", "/otel/"],
    redactedIncomingQueryParams: SENSITIVE_QUERY_PARAMS,
  });
}
