import { isMainThread } from "node:worker_threads";
import { startNodeTelemetry } from "@maindeck/client-clickstack/node";
import { otlpEndpoint } from "@maindeck/otel/env";
import { loadEnvironment } from "./env.ts";

function environmentLoaded(): boolean {
  try {
    loadEnvironment();
    return true;
  } catch {
    return false;
  }
}

if (isMainThread && environmentLoaded() && otlpEndpoint()) {
  startNodeTelemetry({ serviceName: "maindeck-cdc" });
}
