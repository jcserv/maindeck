import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MoxfieldHttpError,
  MoxfieldUnavailableError,
  fetchMoxfieldDeck,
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

describe("fetchMoxfieldDeck", () => {
  it("normalizes boards and drops entries without a card name", async () => {
    const fetchMock = stubJson({
      name: "My Deck",
      format: "commander",
      boards: {
        mainboard: {
          cards: {
            a: { card: { name: "Sol Ring" }, quantity: 2 },
            b: { card: {}, quantity: 1 },
            c: { card: { name: "Brainstorm" } },
          },
        },
        sideboard: { cards: {} },
        broken: null,
      },
    });

    const deck = await fetchMoxfieldDeck("abc", { cache: "no-store" });

    expect(deck).toEqual({
      name: "My Deck",
      format: "commander",
      boards: {
        mainboard: [
          { name: "Sol Ring", quantity: 2 },
          { name: "Brainstorm", quantity: 1 },
        ],
        sideboard: [],
      },
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api2.moxfield.com/v3/decks/all/abc",
      expect.objectContaining({ cache: "no-store" }),
    );
  });

  it("returns nulls and no boards for a sparse payload", async () => {
    stubJson({});

    expect(await fetchMoxfieldDeck("abc")).toEqual({ name: null, format: null, boards: {} });
  });

  it("throws MoxfieldHttpError carrying the status on a non-2xx", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 403 })));

    await expect(fetchMoxfieldDeck("abc")).rejects.toMatchObject({
      name: "MoxfieldHttpError",
      status: 403,
    });
    await expect(fetchMoxfieldDeck("abc")).rejects.toBeInstanceOf(MoxfieldHttpError);
  });

  it("throws MoxfieldUnavailableError on a network failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("ECONNREFUSED");
      }),
    );

    await expect(fetchMoxfieldDeck("abc")).rejects.toBeInstanceOf(MoxfieldUnavailableError);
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

    const pending = expect(fetchMoxfieldDeck("abc")).rejects.toThrow(/timeout/);
    await vi.advanceTimersByTimeAsync(10_000);
    await pending;
  });
});
