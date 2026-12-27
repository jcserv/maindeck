import { SpanStatusCode, trace } from "@opentelemetry/api";

export function withActiveSpan<Result>(
  tracerName: string,
  spanName: string,
  fn: () => Promise<Result>,
): Promise<Result> {
  return trace.getTracer(tracerName).startActiveSpan(spanName, async (span) => {
    try {
      return await fn();
    } catch (err) {
      span.recordException(err instanceof Error ? err : String(err));
      span.setStatus({ code: SpanStatusCode.ERROR });
      throw err;
    } finally {
      span.end();
    }
  });
}
