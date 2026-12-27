import { context, trace, TraceFlags } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { logInfo } from "../telemetry";

const spanContext = {
  traceId: "0af7651916cd43dd8448eb211c80319c",
  spanId: "b7ad6b7169203331",
  traceFlags: TraceFlags.SAMPLED,
};

function lastLine(spy: ReturnType<typeof vi.spyOn>): Record<string, unknown> {
  return JSON.parse(String(spy.mock.calls.at(-1)?.[0])) as Record<string, unknown>;
}

describe("log trace context", () => {
  beforeAll(() => {
    context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  });
  afterAll(() => context.disable());
  afterEach(() => vi.restoreAllMocks());

  it("adds the active span's ids to a line logged inside it", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const active = trace.setSpan(context.active(), trace.wrapSpanContext(spanContext));

    context.with(active, () => logInfo({ source: "test" }, "inside"));

    expect(lastLine(log)).toMatchObject({
      trace_id: spanContext.traceId,
      span_id: spanContext.spanId,
    });
  });

  it("leaves the ids out when no span is active", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);

    logInfo({ source: "test" }, "outside");

    const line = lastLine(log);
    expect(line).not.toHaveProperty("trace_id");
    expect(line).not.toHaveProperty("span_id");
  });
});
