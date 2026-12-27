const serviceName = process.env["NEXT_PUBLIC_OTEL_BROWSER_SERVICE_NAME"];

if (serviceName) {
  void import("@maindeck/client-clickstack/browser").then(
    ({ startBrowserTelemetry }) =>
      startBrowserTelemetry({
        endpoint: "/otel",
        serviceName,
        resourceAttributes: JSON.parse(
          process.env["NEXT_PUBLIC_OTEL_RESOURCE_ATTRIBUTES"] ?? "{}",
        ) as Record<string, string>,
      }),
  );
}
