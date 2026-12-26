import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({
  cacheLife: vi.fn(),
  cacheTag: vi.fn(),
}));
vi.mock("@maindeck/utils/telemetry", () => ({ logWarn: vi.fn() }));
vi.mock("@maindeck/lib/search/card-search", () => ({ findCardsByNames: vi.fn() }));

import type { CardSearchResult } from "@maindeck/lib/search/card-search";
import { findCardsByNames } from "@maindeck/lib/search/card-search";
import { EdhrecUnavailableError } from "@maindeck/client-edhrec/client";
import { getEdhrecSuggestions } from "../commander-suggestions";

const findMock = vi.mocked(findCardsByNames);

function card(id: number, name: string): CardSearchResult {
  return {
    id,
    name,
    mainType: "Creature",
    typeLine: "Creature",
    manaCost: "{R}",
    imageUri: `${id}.jpg`,
    legalities: {},
    gameChanger: false,
    colorIdentity: ["R"],
  };
}

/** Minimal EDHREC page shape: container.json_dict.cardlists[].cardviews[]. */
function page(cardviews: Array<Record<string, unknown>>) {
  return {
    container: {
      json_dict: {
        cardlists: [{ header: "High Synergy Cards", cardviews }],
      },
    },
  };
}

function mockFetchOnce(body: unknown, init: { ok?: boolean; status?: number } = {}) {
  const ok = init.ok ?? true;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok,
      status: init.status ?? (ok ? 200 : 500),
      json: async () => body,
    })),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("getEdhrecSuggestions", () => {
  it("maps EDHREC names to local cards preserving ranking order", async () => {
    mockFetchOnce(
      page([
        { name: "Lightning Bolt", synergy: 0.42, inclusion: 100 },
        { name: "Goblin Welder", synergy: 0.3, inclusion: 80 },
      ]),
    );
    // findCardsByNames returns local rows; suggestions inherit its order.
    findMock.mockResolvedValue([card(1, "Lightning Bolt"), card(2, "Goblin Welder")]);

    const out = await getEdhrecSuggestions("norin-the-wary");

    expect(findMock).toHaveBeenCalledWith(["Lightning Bolt", "Goblin Welder"]);
    expect(out.map((c) => c.name)).toEqual(["Lightning Bolt", "Goblin Welder"]);
    expect(out[0]).toMatchObject({ synergy: 0.42, inclusion: 100 });
    expect(out[1]).toMatchObject({ synergy: 0.3, inclusion: 80 });
  });

  it("throws EdhrecUnavailableError on a degraded 200 with no cardlists array", async () => {
    // A malformed-but-200 payload must NOT be cached as an empty result, so it
    // throws like an upstream failure instead of returning [].
    mockFetchOnce({ container: { json_dict: {} } });

    await expect(getEdhrecSuggestions("unknown")).rejects.toBeInstanceOf(
      EdhrecUnavailableError,
    );
    expect(findMock).not.toHaveBeenCalled();
  });

  it("returns an empty list (no DB call) for a genuinely-empty commander", async () => {
    // cardlists is present but yields no usable names — cacheable empty result.
    mockFetchOnce({ container: { json_dict: { cardlists: [] } } });

    const out = await getEdhrecSuggestions("empty-commander");

    expect(out).toEqual([]);
    expect(findMock).not.toHaveBeenCalled();
  });

  it("drops names with no local card row", async () => {
    mockFetchOnce(
      page([
        { name: "Real Card", synergy: 0.5, inclusion: 50 },
        { name: "Uningested Card", synergy: 0.4, inclusion: 40 },
      ]),
    );
    // Only the first name resolves locally.
    findMock.mockResolvedValue([card(7, "Real Card")]);

    const out = await getEdhrecSuggestions("c");

    expect(out.map((c) => c.name)).toEqual(["Real Card"]);
  });

  it("defaults synergy/inclusion to 0 when the resolved card has no meta entry at all", async () => {
    // findCardsByNames is mocked and can resolve a row that doesn't match any
    // ranked name (neither full name nor DFC front face) — meta lookup misses
    // entirely and both the front-face fallback and the synergy/inclusion
    // nullish-coalescing fall through to their defaults.
    mockFetchOnce(page([{ name: "Real Card", synergy: 0.5, inclusion: 50 }]));
    findMock.mockResolvedValue([card(8, "Unrelated Card")]);

    const out = await getEdhrecSuggestions("c");

    expect(out[0]).toMatchObject({ synergy: 0, inclusion: 0 });
  });

  it("attaches synergy/inclusion to a DFC matched by its front face", async () => {
    // EDHREC emits only the front face; findCardsByNames returns the canonical
    // combined name. Meta lookup must fall back to the front face.
    mockFetchOnce(
      page([{ name: "Delver of Secrets", synergy: 0.7, inclusion: 70 }]),
    );
    findMock.mockResolvedValue([
      card(9, "Delver of Secrets // Insectile Aberration"),
    ]);

    const out = await getEdhrecSuggestions("commander");

    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ synergy: 0.7, inclusion: 70 });
  });

  it("throws EdhrecUnavailableError on a non-2xx upstream response", async () => {
    mockFetchOnce({}, { ok: false, status: 404 });

    await expect(getEdhrecSuggestions("missing")).rejects.toBeInstanceOf(
      EdhrecUnavailableError,
    );
    expect(findMock).not.toHaveBeenCalled();
  });

  it("indexes a combined DFC name by its front face when EDHREC emits the full name", async () => {
    // EDHREC occasionally returns the combined "A // B" oracle name rather than
    // just the front face. The meta map must store a front-face key so that
    // findCardsByNames results (which may use only the front face) resolve correctly.
    mockFetchOnce(
      page([
        { name: "Delver of Secrets // Insectile Aberration", synergy: 0.7, inclusion: 70 },
      ]),
    );
    findMock.mockResolvedValue([card(13, "Delver of Secrets")]);

    const out = await getEdhrecSuggestions("commander");

    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ synergy: 0.7, inclusion: 70 });
  });

  it("caps forwarded names at MAX_SUGGESTIONS", async () => {
    const cardviews = Array.from({ length: 450 }, (_, i) => ({
      name: `Card ${i}`,
      synergy: 0,
      inclusion: 0,
    }));
    mockFetchOnce(page(cardviews));
    findMock.mockResolvedValue([]);

    await getEdhrecSuggestions("prolific-commander");

    expect(findMock).toHaveBeenCalledTimes(1);
    expect(findMock.mock.calls[0]?.[0]).toHaveLength(400);
  });
});
