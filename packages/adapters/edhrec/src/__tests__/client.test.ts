import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EdhrecUnavailableError,
  extractRankedNames,
  fetchEdhrecPage,
} from "../client";

function page(...cardlists: unknown[]) {
  return { container: { json_dict: { cardlists } } };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("fetchEdhrecPage", () => {
  it("throws EdhrecUnavailableError when the fetch rejects (network/timeout)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw Object.assign(new Error("aborted"), { name: "AbortError" });
      }),
    );

    await expect(fetchEdhrecPage("slow")).rejects.toBeInstanceOf(
      EdhrecUnavailableError,
    );
  });

  it("throws EdhrecUnavailableError on a non-abort network failure", async () => {
    // A plain (non-AbortError) rejection is the "fetch failed" reason, distinct
    // from the timeout path.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("ECONNREFUSED");
      }),
    );

    await expect(fetchEdhrecPage("down")).rejects.toBeInstanceOf(
      EdhrecUnavailableError,
    );
  });

  it("aborts the upstream fetch once the timeout elapses", async () => {
    vi.useFakeTimers();
    // Stay pending until the request's own AbortSignal fires, simulating a slow
    // EDHREC; the internal timeout must trip the abort and surface as unavailable.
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

    const pending = fetchEdhrecPage("slow");
    const assertion = expect(pending).rejects.toBeInstanceOf(
      EdhrecUnavailableError,
    );
    await vi.advanceTimersByTimeAsync(4_000);
    await assertion;

    vi.useRealTimers();
  });
});

describe("extractRankedNames", () => {
  it("dedupes names that appear across cardlists, keeping the first ranking", () => {
    expect(
      extractRankedNames(
        page(
          { cardviews: [{ name: "Sol Ring", synergy: 0.9, inclusion: 500 }] },
          { cardviews: [{ name: "Sol Ring", synergy: 0.1, inclusion: 10 }] },
        ),
        10,
      ),
    ).toEqual([{ name: "Sol Ring", synergy: 0.9, inclusion: 500 }]);
  });

  it("treats non-number synergy/inclusion as 0", () => {
    expect(
      extractRankedNames(
        page({
          cardviews: [{ name: "Sol Ring", synergy: null, inclusion: "a lot" }],
        }),
        10,
      ),
    ).toEqual([{ name: "Sol Ring", synergy: 0, inclusion: 0 }]);
  });

  it("skips cardlists whose cardviews is not an array", () => {
    expect(
      extractRankedNames(
        page(
          { header: "Bad bucket", cardviews: null },
          {
            cardviews: [
              { name: "Lightning Bolt", synergy: 0.5, inclusion: 50 },
            ],
          },
        ),
        10,
      ),
    ).toEqual([{ name: "Lightning Bolt", synergy: 0.5, inclusion: 50 }]);
  });

  it("skips cardviews with a non-string or empty name", () => {
    expect(
      extractRankedNames(
        page({
          cardviews: [
            { name: 42, synergy: 0.1, inclusion: 10 },
            { name: "   ", synergy: 0.2, inclusion: 20 },
            { name: "Real Card", synergy: 0.5, inclusion: 50 },
          ],
        }),
        10,
      ),
    ).toEqual([{ name: "Real Card", synergy: 0.5, inclusion: 50 }]);
  });
});
