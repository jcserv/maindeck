import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ArchidektHttpError,
  ArchidektUnavailableError,
  fetchArchidektDeck,
} from "../client";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function stubJson(body: unknown) {
  const fetchMock = vi.fn(async () => ({ ok: true, json: async () => body }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("fetchArchidektDeck", () => {
  it("normalizes a deck and drops slots without an oracle card name", async () => {
    const fetchMock = stubJson({
      name: "Test Deck",
      deckFormat: 3,
      cards: [
        { card: { oracleCard: { name: "Sol Ring" } }, quantity: 2, categories: ["Ramp"] },
        { card: {}, quantity: 1, categories: [] },
        { card: { oracleCard: { name: "Brainstorm" } } },
      ],
    });

    const deck = await fetchArchidektDeck("123", { cache: "no-store" });

    expect(deck).toEqual({
      name: "Test Deck",
      formatId: 3,
      cards: [
        { name: "Sol Ring", quantity: 2, categories: ["Ramp"] },
        { name: "Brainstorm", quantity: 1, categories: [] },
      ],
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://archidekt.com/api/decks/123/",
      expect.objectContaining({ cache: "no-store" }),
    );
  });

  it("returns nulls and no cards for a sparse payload", async () => {
    stubJson({});

    expect(await fetchArchidektDeck("123")).toEqual({ name: null, formatId: null, cards: [] });
  });

  it("throws ArchidektHttpError carrying the status on a non-2xx", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 404 })));

    await expect(fetchArchidektDeck("123")).rejects.toMatchObject({
      name: "ArchidektHttpError",
      status: 404,
    });
    await expect(fetchArchidektDeck("123")).rejects.toBeInstanceOf(ArchidektHttpError);
  });

  it("throws ArchidektUnavailableError on a network failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("ECONNREFUSED");
      }),
    );

    await expect(fetchArchidektDeck("123")).rejects.toBeInstanceOf(ArchidektUnavailableError);
  });

  it("aborts the upstream fetch once the timeout elapses", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, opts: { signal: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            opts.signal.addEventListener("abort", () =>
              reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
            );
          }),
      ),
    );

    const pending = expect(fetchArchidektDeck("123")).rejects.toThrow(/timeout/);
    await vi.advanceTimersByTimeAsync(10_000);
    await pending;
  });
});
