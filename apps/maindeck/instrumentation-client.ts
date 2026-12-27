const serviceName = process.env["NEXT_PUBLIC_OTEL_BROWSER_SERVICE_NAME"];

if (serviceName) {
  void Promise.all([
    import("@maindeck/client-clickstack/browser"),
    import("@maindeck/otel/redact"),
  ]).then(([{ startBrowserTelemetry }, { redactQueryParams, SENSITIVE_QUERY_PARAMS }]) =>
    startBrowserTelemetry({
      endpoint: "/otel",
      serviceName,
      resourceAttributes: JSON.parse(
        process.env["NEXT_PUBLIC_OTEL_RESOURCE_ATTRIBUTES"] ?? "{}",
      ) as Record<string, string>,
      sanitizeUrl: (url) => redactQueryParams(url, SENSITIVE_QUERY_PARAMS),
    }),
  );
}
