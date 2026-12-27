import {
  seedCard,
  seedPrinting,
} from "@maindeck/lib/__tests__/integration/fixtures";
import { describe, expect, it } from "vitest";
import {
  findCardsByNamePrefix,
  findCardsByNamesInsensitive,
  findFirstPrintingRows,
  findPrintingsByCollectorLookups,
} from "../../repo";

const FIRST_PRINTING_ID = 2_000_000_000;

describe("findFirstPrintingRows", () => {
  it("returns the lowest-id Printing of each requested Card with numeric prices", async () => {
    const [bolt, ring, unrequested] = [
      await seedCard(),
      await seedCard(),
      await seedCard(),
    ];
    await seedPrinting({ id: FIRST_PRINTING_ID + 1, cardId: bolt.id });
    const boltFirst = await seedPrinting({
      id: FIRST_PRINTING_ID,
      cardId: bolt.id,
      priceUsd: "1.25",
      priceUsdFoil: "3.50",
      backImageUri: "https://cards.example.test/back.jpg",
    });
    const ringFirst = await seedPrinting({ cardId: ring.id });
    await seedPrinting({ cardId: unrequested.id });

    expect(await findFirstPrintingRows([ring.id, bolt.id])).toEqual([
      {
        cardId: bolt.id,
        id: boltFirst.id,
        imageUri: boltFirst.imageUri,
        backImageUri: "https://cards.example.test/back.jpg",
        priceUsd: 1.25,
        priceUsdFoil: 3.5,
      },
      {
        cardId: ring.id,
        id: ringFirst.id,
        imageUri: ringFirst.imageUri,
        backImageUri: null,
        priceUsd: null,
        priceUsdFoil: null,
      },
    ]);
  });
});

describe("findPrintingsByCollectorLookups", () => {
  it("matches Card, set and collector number together, not across lookups", async () => {
    const card = await seedCard();
    const wanted = { cardId: card.id, setCode: "lea", collectorNumber: "1" };
    const alsoWanted = { cardId: card.id, setCode: "leb", collectorNumber: "2" };
    const first = await seedPrinting(wanted);
    const second = await seedPrinting(alsoWanted);
    await seedPrinting({ ...wanted, collectorNumber: "2" });
    await seedPrinting({ ...alsoWanted, collectorNumber: "1" });

    const found = await findPrintingsByCollectorLookups([wanted, alsoWanted]);

    expect(found.map((p) => p.id).sort((a, b) => a - b)).toEqual([
      first.id,
      second.id,
    ]);
  });
});

describe("Card name lookups", () => {
  it("ignore case for a full name and for a prefix", async () => {
    const bolt = await seedCard({ name: "Lightning Bolt" });
    await seedCard({ name: "Chain Lightning" });
    const expected = [{ id: bolt.id, name: "Lightning Bolt" }];

    expect(await findCardsByNamesInsensitive(["LIGHTNING bolt"])).toEqual(
      expected,
    );
    expect(await findCardsByNamePrefix("lightn", 10)).toEqual(expected);
  });
});
