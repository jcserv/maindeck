const serviceName = process.env["NEXT_PUBLIC_OTEL_BROWSER_SERVICE_NAME"];

if (serviceName) {
  void import("@clickhouse/clickstack-browser").then(({ init }) =>
    init({
      endpoint: "/otel",
      serviceName,
      resourceAttributes: JSON.parse(
        process.env["NEXT_PUBLIC_OTEL_RESOURCE_ATTRIBUTES"] ?? "{}",
      ) as Record<string, string>,
      replay: false,
    }),
  );
}
