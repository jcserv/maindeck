import { SpanStatusCode, trace, type Span } from "@opentelemetry/api";
import { afterEach, describe, expect, it, vi } from "vitest";
import { withActiveSpan } from "../span";

function stubTracer() {
  const span = {
    recordException: vi.fn(),
    setStatus: vi.fn(),
    end: vi.fn(),
  };
  const startActiveSpan = vi.fn((_name: string, fn: (span: Span) => unknown) =>
    fn(span as unknown as Span),
  );
  vi.spyOn(trace, "getTracer").mockReturnValue({
    startActiveSpan,
  } as unknown as ReturnType<typeof trace.getTracer>);
  return { span, startActiveSpan };
}

afterEach(() => vi.restoreAllMocks());

describe("withActiveSpan", () => {
  it("ends the span and returns the result", async () => {
    const { span, startActiveSpan } = stubTracer();

    await expect(withActiveSpan("tracer", "work", async () => 7)).resolves.toBe(7);

    expect(startActiveSpan).toHaveBeenCalledWith("work", expect.any(Function));
    expect(span.setStatus).not.toHaveBeenCalled();
    expect(span.end).toHaveBeenCalledOnce();
  });

  it("marks the span failed, ends it, and rethrows", async () => {
    const { span } = stubTracer();
    const failure = new Error("boom");

    await expect(
      withActiveSpan("tracer", "work", async () => {
        throw failure;
      }),
    ).rejects.toBe(failure);

    expect(span.recordException).toHaveBeenCalledWith(failure);
    expect(span.setStatus).toHaveBeenCalledWith({ code: SpanStatusCode.ERROR });
    expect(span.end).toHaveBeenCalledOnce();
  });

  it("records a thrown non-error as its string form", async () => {
    const { span } = stubTracer();

    await expect(
      withActiveSpan("tracer", "work", async () => {
        throw "nope";
      }),
    ).rejects.toBe("nope");

    expect(span.recordException).toHaveBeenCalledWith("nope");
  });
});
