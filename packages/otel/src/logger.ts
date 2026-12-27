/**
 * Minimal structured logging for Vercel.
 *
 * Emits one JSON line per event to stdout (info/debug) or stderr (warn/error),
 * which Vercel indexes and lets us filter by any field (`source`, `runId`, etc.).
 */

import { trace } from "@opentelemetry/api";

type LogLevel = "debug" | "info" | "warn" | "error";

interface LogContext {
  /** Logical subsystem — e.g. "scryfall", "deck.action", "search". */
  source: string;
  /** Workflow run ID, request ID, etc. — anything useful for correlating lines. */
  runId?: string;
  userId?: string;
  /** Additional bag for source-specific fields. Must be JSON-serialisable. */
  [key: string]: unknown;
}

interface LogPayload extends LogContext {
  level: LogLevel;
  timestamp: string;
  message: string;
  error?: { name: string; message: string; stack?: string };
}

function activeTraceContext(): { trace_id: string; span_id: string } | undefined {
  const spanContext = trace.getActiveSpan()?.spanContext();
  if (!spanContext || !trace.isSpanContextValid(spanContext)) return undefined;
  return { trace_id: spanContext.traceId, span_id: spanContext.spanId };
}

function emit(payload: LogPayload): void {
  const line = JSON.stringify({ ...payload, ...activeTraceContext() });
  if (payload.level === "error" || payload.level === "warn") {
    // biome-ignore lint/suspicious/noConsole: structured logging entry point
    console.error(line);
  } else {
    // biome-ignore lint/suspicious/noConsole: structured logging entry point
    console.log(line);
  }
}

function serializeError(err: unknown): NonNullable<LogPayload["error"]> {
  if (err instanceof Error) {
    return {
      name: err.name,
      message: err.message,
      ...(err.stack !== undefined && { stack: err.stack }),
    };
  }
  return { name: "UnknownError", message: String(err) };
}

export function logInfo(ctx: LogContext, message: string): void {
  emit({ ...ctx, level: "info", timestamp: new Date().toISOString(), message });
}

export function logWarn(ctx: LogContext, message: string, err?: unknown): void {
  emit({
    ...ctx,
    level: "warn",
    timestamp: new Date().toISOString(),
    message,
    ...(err !== undefined && { error: serializeError(err) }),
  });
}

export function logError(ctx: LogContext, message: string, err: unknown): void {
  emit({
    ...ctx,
    level: "error",
    timestamp: new Date().toISOString(),
    message,
    error: serializeError(err),
  });
}
