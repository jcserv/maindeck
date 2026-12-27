import { flush, init } from "@clickhouse/clickstack-node";

interface NodeTelemetryOptions {
  serviceName: string;
  ignoreIncomingPathPrefixes?: string[];
  redactedIncomingQueryParams?: string[];
}

export function startNodeTelemetry({
  serviceName,
  ignoreIncomingPathPrefixes = [],
  redactedIncomingQueryParams,
}: NodeTelemetryOptions): void {
  init({
    serviceName,
    instrumentations: {
      "@opentelemetry/instrumentation-http": {
        ignoreIncomingRequestHook: (request) =>
          ignoreIncomingPathPrefixes.some(
            (prefix) => request.url?.startsWith(prefix) === true,
          ),
        ...(redactedIncomingQueryParams && {
          redactedQueryParamsServer: redactedIncomingQueryParams,
        }),
      },
    },
  });
}

export function flushNodeTelemetry(): Promise<void> {
  return flush();
}
