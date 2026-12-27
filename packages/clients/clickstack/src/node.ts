import { flush, init } from "@clickhouse/clickstack-node";

interface NodeTelemetryOptions {
  serviceName: string;
  ignoreIncomingPathPrefixes?: string[];
}

export function startNodeTelemetry({
  serviceName,
  ignoreIncomingPathPrefixes = [],
}: NodeTelemetryOptions): void {
  init({
    serviceName,
    instrumentations: {
      "@opentelemetry/instrumentation-http": {
        ignoreIncomingRequestHook: (request) =>
          ignoreIncomingPathPrefixes.some(
            (prefix) => request.url?.startsWith(prefix) === true,
          ),
      },
    },
  });
}

export function flushNodeTelemetry(): Promise<void> {
  return flush();
}
