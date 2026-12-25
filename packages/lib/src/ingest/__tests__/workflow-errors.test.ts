import { describe, expect, it } from "vitest";
import { FatalError, RetryableError } from "workflow";
import {
  MtgjsonHttpError,
  MtgjsonResponseError,
} from "@maindeck/adapter-mtgjson/client";
import { ScryfallHttpError } from "@maindeck/adapter-scryfall/client";
import { withWorkflowErrors } from "../workflow-errors";

function translate(err: unknown): Promise<unknown> {
  return withWorkflowErrors(Promise.reject(err)).catch((e: unknown) => e);
}

describe("withWorkflowErrors", () => {
  it.each([
    ["mtgjson 404", new MtgjsonHttpError("x: 404", 404, undefined), FatalError],
    ["mtgjson malformed body", new MtgjsonResponseError("x: malformed"), FatalError],
    ["mtgjson 429", new MtgjsonHttpError("x: 429", 429, undefined), RetryableError],
    ["scryfall 400", new ScryfallHttpError("x: 400", 400, undefined), FatalError],
    ["scryfall 429", new ScryfallHttpError("x: 429", 429, undefined), RetryableError],
    ["scryfall 500", new ScryfallHttpError("x: 500", 500, undefined), RetryableError],
    ["scryfall 200 without a body", new ScryfallHttpError("x: 200", 200, undefined), RetryableError],
  ])("classifies %s", async (_label, err, expected) => {
    const out = await translate(err);
    expect(out).toBeInstanceOf(expected);
    expect((out as Error).message).toBe(err.message);
  });

  it("schedules a 429 retry at the upstream Retry-After time", async () => {
    const retryAfter = new Date(Date.now() + 60_000);
    const out = await translate(new ScryfallHttpError("x: 429", 429, retryAfter));
    expect((out as RetryableError).retryAfter).toEqual(retryAfter);
  });

  it("leaves unrecognized errors untouched", async () => {
    const err = new Error("fetch failed");
    expect(await translate(err)).toBe(err);
  });
});
