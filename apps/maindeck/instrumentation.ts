export async function register() {
  if (process.env["NEXT_RUNTIME"] !== "nodejs") return;
  if (!process.env["OTEL_EXPORTER_OTLP_ENDPOINT"]?.trim()) return;

  const { init } = await import("@clickhouse/clickstack-node");
  init({
    serviceName: "maindeck",
    instrumentations: {
      "@opentelemetry/instrumentation-http": {
        ignoreIncomingRequestHook: (request) =>
          request.url?.startsWith("/_next/static/") === true ||
          request.url?.startsWith("/otel/") === true,
      },
    },
  });
}
