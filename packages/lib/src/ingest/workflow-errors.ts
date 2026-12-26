import { FatalError, RetryableError } from "workflow";
import {
  MtgjsonHttpError,
  MtgjsonResponseError,
} from "@maindeck/adapter-mtgjson/client";
import { ScryfallHttpError } from "@maindeck/adapter-scryfall/client";

function rateLimited(err: MtgjsonHttpError | ScryfallHttpError): RetryableError {
  const { retryAfter } = err;
  return new RetryableError(
    err.message,
    retryAfter !== undefined ? { retryAfter } : undefined,
  );
}

// Map an upstream failure to the workflow's error model so the runtime knows
// whether to retry. 4xx is a permanent client-side bug (URL, headers, our
// account), 429 is rate-limit (honor `Retry-After`), 5xx is transient.
// See `node_modules/workflow/docs/foundations/errors-and-retries.mdx` and
// `node_modules/workflow/docs/api-reference/workflow/{fatal-error,retryable-error}.mdx`.
function toWorkflowError(err: unknown): unknown {
  if (err instanceof MtgjsonResponseError) return new FatalError(err.message);
  // MTGJSON 5xx never reaches here in practice: `fetchWithRetry` retries 5xx
  // and surfaces a plain Error of its own once attempts are exhausted.
  if (err instanceof MtgjsonHttpError) {
    return err.status === 429 ? rateLimited(err) : new FatalError(err.message);
  }
  if (err instanceof ScryfallHttpError) {
    if (err.status === 429) return rateLimited(err);
    if (err.status >= 400 && err.status < 500) {
      return new FatalError(err.message);
    }
    return new RetryableError(err.message);
  }
  return err;
}

export async function withWorkflowErrors<T>(request: Promise<T>): Promise<T> {
  try {
    return await request;
  } catch (err) {
    throw toWorkflowError(err);
  }
}
