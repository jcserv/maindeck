import { describe, expect, it, vi } from "vitest";
import {
  dedupeCards,
  diffCards,
  diffPrintings,
  fallbackSlug,
  type ExistingCardRow,
  type ExistingPrintingRow,
} from "@maindeck/lib/scryfall/diff";
import { toCardCreate, type PrintingCreateData } from "@maindeck/lib/scryfall/map";
import type { ScryfallCard } from "@maindeck/adapter-scryfall/types";

vi.mock("@maindeck/utils/telemetry", () => ({
  logWarn: vi.fn(),
}));

const PLAYABLE = { modern: "legal" };
const UNPLAYABLE = { modern: "not_legal" };

function makeCard(overrides: Partial<ScryfallCard> = {}): ScryfallCard {
  return {
    id: "scry-1",
    lang: "en",
    layout: "normal",
    games: ["paper"],
    name: "Test Card",
    type_line: "Creature — Wizard",
    oracle_text: "Do a thing.",
    mana_cost: "{1}{U}",
    cmc: 2,
    colors: ["U"],
    color_identity: ["U"],
    keywords: ["Flying"],
    power: "1",
    toughness: "2",
    legalities: { standard: "legal" },
    reserved: false,
    game_changer: false,
    set: "tst",
    set_name: "Test Set",
    collector_number: "1",
    finishes: ["nonfoil"],
    image_uris: { normal: "https://img/x.png" },
    prices: {},
    ...overrides,
  };
}

function makePrinting(
  overrides: Partial<PrintingCreateData> = {},
): PrintingCreateData {
  return {
    scryfallId: "scry-1",
    cardId: 1,
    setCode: "tst",
    setName: "Test Set",
    collectorNumber: "1",
    finishes: ["nonfoil"],
    imageUri: "https://img/x.png",
    backImageUri: null,
    artist: null,
    flavorText: null,
    releasedAt: null,
    priceUsd: null,
    priceUsdFoil: null,
    priceUsdEtched: null,
    rarity: null,
    version: "v1",
    ...overrides,
  } as PrintingCreateData;
}

describe("dedupeCards", () => {
  it("collapses duplicate names, keeping the first occurrence", () => {
    const a = makeCard({ id: "a", name: "Lightning Bolt" });
    const b = makeCard({ id: "b", name: "Lightning Bolt" });
    const map = dedupeCards([a, b]);
    expect(map.size).toBe(1);
    expect(map.has("Lightning Bolt")).toBe(true);
  });

  it("keeps unrelated cards", () => {
    const a = makeCard({ id: "a", name: "Lightning Bolt" });
    const b = makeCard({ id: "b", name: "Counterspell" });
    const map = dedupeCards([a, b]);
    expect(map.size).toBe(2);
  });
});

describe("diffCards", () => {
  it("inserts cards that don't match an existing row", () => {
    const incoming = dedupeCards([makeCard({ name: "Lightning Bolt" })]);
    const diff = diffCards(incoming, []);
    expect(diff.toInsert).toHaveLength(1);
    expect(diff.toUpdate).toHaveLength(0);
    expect(diff.unchangedIds.size).toBe(0);
  });

  it("flags rows whose version differs as updates", () => {
    const create = toCardCreate(makeCard({ name: "Lightning Bolt" }));
    const incoming = new Map([[create.name, create]]);
    const existing: ExistingCardRow[] = [
      {
        id: 7,
        name: "Lightning Bolt",
        version: "old-version",
        nameSlug: create.nameSlug ?? null,
        legalities: PLAYABLE,
      },
    ];
    const diff = diffCards(incoming, existing);
    expect(diff.toUpdate).toHaveLength(1);
    expect(diff.updateIds.get("Lightning Bolt")).toBe(7);
  });

  it("treats matching version + non-null slug as unchanged", () => {
    const create = toCardCreate(makeCard({ name: "Lightning Bolt" }));
    const incoming = new Map([[create.name, create]]);
    const existing: ExistingCardRow[] = [
      {
        id: 7,
        name: "Lightning Bolt",
        version: create.version,
        nameSlug: create.nameSlug ?? "lightning-bolt",
        legalities: PLAYABLE,
      },
    ];
    const diff = diffCards(incoming, existing);
    expect(diff.toUpdate).toHaveLength(0);
    expect(diff.toInsert).toHaveLength(0);
    expect(diff.unchangedIds.get("Lightning Bolt")).toBe(7);
  });

  it("forces an update when stored slug is null (backfill)", () => {
    const create = toCardCreate(makeCard({ name: "Lightning Bolt" }));
    const incoming = new Map([[create.name, create]]);
    const existing: ExistingCardRow[] = [
      {
        id: 7,
        name: "Lightning Bolt",
        version: create.version,
        nameSlug: null,
        legalities: PLAYABLE,
      },
    ];
    const diff = diffCards(incoming, existing);
    expect(diff.toUpdate).toHaveLength(1);
  });

  it("stores a card under its fallback slug when another card owns the slug", () => {
    const joke = toCardCreate(makeCard({ name: "Lava, Axe", legalities: {} }));
    const diff = diffCards(new Map([[joke.name, joke]]), [
      {
        id: 9,
        name: "Lava Axe",
        version: "v9",
        nameSlug: "lava-axe",
        legalities: PLAYABLE,
      },
    ]);
    expect(diff.reslugs).toEqual([]);
    expect(diff.toInsert).toEqual([
      { ...joke, nameSlug: fallbackSlug("lava-axe", "Lava, Axe") },
    ]);
  });

  it("keeps the slug with its current owner when both cards are playable", () => {
    const create = toCardCreate(makeCard({ name: "Lava, Axe" }));
    const diff = diffCards(new Map([[create.name, create]]), [
      {
        id: 9,
        name: "Lava Axe",
        version: "v9",
        nameSlug: "lava-axe",
        legalities: PLAYABLE,
      },
    ]);
    expect(diff.reslugs).toEqual([]);
    expect(diff.toInsert[0]?.nameSlug).toBe(
      fallbackSlug("lava-axe", "Lava, Axe"),
    );
  });

  it("moves the slug from an unplayable existing card to a playable one", () => {
    const real = toCardCreate(makeCard({ name: "Lava Axe" }));
    const diff = diffCards(new Map([[real.name, real]]), [
      {
        id: 9,
        name: "Lava, Axe",
        version: "v9",
        nameSlug: "lava-axe",
        legalities: UNPLAYABLE,
      },
    ]);
    expect(diff.reslugs).toEqual([
      {
        id: 9,
        previousSlug: "lava-axe",
        nameSlug: fallbackSlug("lava-axe", "Lava, Axe"),
      },
    ]);
    expect(diff.toInsert).toEqual([{ ...real, nameSlug: "lava-axe" }]);
  });

  it.each([
    ["playable card first", ["Lava Axe", "Lava, Axe"]],
    ["playable card last", ["Lava, Axe", "Lava Axe"]],
  ])("gives the playable card the slug within a batch: %s", (_label, order) => {
    const incoming = dedupeCards(
      order.map((name) =>
        makeCard({
          name,
          legalities: name === "Lava Axe" ? { modern: "legal" } : {},
        }),
      ),
    );
    const diff = diffCards(incoming, []);
    const slugs = new Map(diff.toInsert.map((c) => [c.name, c.nameSlug]));
    expect(slugs.get("Lava Axe")).toBe("lava-axe");
    expect(slugs.get("Lava, Axe")).toBe(fallbackSlug("lava-axe", "Lava, Axe"));
  });

  it("does not rewrite a pair that is already resolved", () => {
    const real = toCardCreate(makeCard({ name: "Lava Axe" }));
    const joke = toCardCreate(makeCard({ name: "Lava, Axe", legalities: {} }));
    const incoming = new Map([
      [joke.name, joke],
      [real.name, real],
    ]);
    const diff = diffCards(incoming, [
      {
        id: 1,
        name: "Lava Axe",
        version: real.version,
        nameSlug: "lava-axe",
        legalities: PLAYABLE,
      },
      {
        id: 2,
        name: "Lava, Axe",
        version: joke.version,
        nameSlug: fallbackSlug("lava-axe", "Lava, Axe"),
        legalities: UNPLAYABLE,
      },
    ]);
    expect(diff.reslugs).toEqual([]);
    expect(diff.toInsert).toEqual([]);
    expect(diff.toUpdate).toEqual([]);
    expect(diff.unchangedIds.size).toBe(2);
  });
});

describe("diffPrintings", () => {
  it("inserts printings whose scryfallId is new", () => {
    const diff = diffPrintings([makePrinting()], []);
    expect(diff.toInsert).toHaveLength(1);
    expect(diff.toUpdate).toHaveLength(0);
    expect(diff.unchanged).toBe(0);
  });

  it("updates printings whose version changed", () => {
    const printing = makePrinting({ version: "v2" });
    const existing: ExistingPrintingRow[] = [
      { scryfallId: printing.scryfallId, version: "v1" },
    ];
    const diff = diffPrintings([printing], existing);
    expect(diff.toUpdate).toHaveLength(1);
  });

  it("skips printings whose version matches", () => {
    const printing = makePrinting({ version: "v1" });
    const existing: ExistingPrintingRow[] = [
      { scryfallId: printing.scryfallId, version: "v1" },
    ];
    const diff = diffPrintings([printing], existing);
    expect(diff.unchanged).toBe(1);
    expect(diff.toInsert).toHaveLength(0);
  });
});
