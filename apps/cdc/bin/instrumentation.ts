import { isMainThread } from "node:worker_threads";
import { init } from "@clickhouse/clickstack-node";
import { loadEnvironment } from "./env.ts";

if (isMainThread) {
  loadEnvironment();
  if (process.env["OTEL_EXPORTER_OTLP_ENDPOINT"]?.trim()) {
    init({ serviceName: "maindeck-cdc" });
  }
}
