import { init } from "@clickhouse/clickstack-browser";

interface BrowserTelemetryOptions {
  serviceName: string;
  endpoint: string;
  resourceAttributes: Record<string, string>;
}

export function startBrowserTelemetry(options: BrowserTelemetryOptions): void {
  init({ ...options, replay: false });
}
