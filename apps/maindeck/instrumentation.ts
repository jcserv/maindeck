import { otlpEndpoint } from "@maindeck/otel/env";
import { SENSITIVE_URL_PARAMS } from "@maindeck/otel/redact";

export async function register() {
  if (process.env["NEXT_RUNTIME"] !== "nodejs") return;
  if (!otlpEndpoint()) return;

  const { startNodeTelemetry } = await import("@maindeck/client-clickstack/node");
  startNodeTelemetry({
    serviceName: "maindeck",
    ignoreIncomingPathPrefixes: ["/_next/static/", "/otel/"],
    redactedIncomingQueryParams: SENSITIVE_URL_PARAMS,
  });
}
