import { prisma } from "@maindeck/db";
import { Format, Visibility, Zone } from "@maindeck/db/generated/prisma/enums";
import {
  seedCard,
  seedDeck,
  seedDeckCard,
  seedPrinting,
} from "@maindeck/lib/__tests__/integration/fixtures";
import { beforeEach, describe, expect, it } from "vitest";
import {
  invalidatedTags,
  signInNewUser,
} from "../../../__tests__/integration/request";
import { createDeckWithImport, importDeck } from "../../import";

const INT4_MAX = 2_147_483_647;

let userId: string;

beforeEach(async () => {
  userId = (await signInNewUser()).id;
});

function seedModernDeck() {
  return seedDeck({ userId, format: Format.MODERN });
}

async function seedPrintingOf(
  name: string,
  setCode: string,
  collectorNumber: string,
  finishes: string[],
) {
  const card =
    (await prisma.card.findUnique({ where: { name } })) ??
    (await seedCard({ name }));
  return seedPrinting({ cardId: card.id, setCode, collectorNumber, finishes });
}

function storedCards(deckId: string) {
  return prisma.deckCard.findMany({
    where: { deckId },
    orderBy: [{ cardId: "asc" }, { printingId: "asc" }, { isFoil: "asc" }],
    select: {
      cardId: true,
      quantity: true,
      zone: true,
      printingId: true,
      isFoil: true,
    },
  });
}

describe("importing a decklist into a Deck", () => {
  it("does not find someone else's Deck", async () => {
    await seedCard({ name: "Lightning Bolt" });
    const deck = await seedDeck();

    await expect(importDeck(deck.id, "1 Lightning Bolt")).rejects.toThrow(
      "NEXT_NOT_FOUND",
    );

    expect(await storedCards(deck.id)).toEqual([]);
    expect(invalidatedTags()).toEqual([]);
  });

  it("rejects text over 100,000 characters", async () => {
    const deck = await seedModernDeck();

    await expect(importDeck(deck.id, "x".repeat(100_001))).rejects.toThrow();

    expect(await storedCards(deck.id)).toEqual([]);
    expect(invalidatedTags()).toEqual([]);
  });

  it("adds the Cards it recognizes, reports the rest and invalidates the Deck", async () => {
    const deck = await seedModernDeck();
    const bolt = await seedCard({ name: "Lightning Bolt" });

    const result = await importDeck(
      deck.id,
      "1 Lightning Bolt\n1 Made Up Card",
    );

    expect(result).toMatchObject({
      added: 1,
      unmatchedCount: 1,
      unmatchedNames: ["Made Up Card"],
    });
    expect(await storedCards(deck.id)).toMatchObject([
      { cardId: bolt.id, quantity: 1 },
    ]);
    expect(invalidatedTags()).toContain(`deck:${deck.id}`);
  });

  it("puts each section's Cards in the matching Zone", async () => {
    const deck = await seedModernDeck();
    const bolt = await seedCard({ name: "Lightning Bolt" });
    const counterspell = await seedCard({ name: "Counterspell" });
    const solRing = await seedCard({ name: "Sol Ring" });

    await importDeck(
      deck.id,
      [
        "Mainboard",
        "1 Lightning Bolt",
        "Sideboard",
        "1 Counterspell",
        "Commander",
        "1 Sol Ring",
      ].join("\n"),
    );

    expect(await storedCards(deck.id)).toMatchObject([
      { cardId: bolt.id, zone: Zone.MAINBOARD },
      { cardId: counterspell.id, zone: Zone.SIDEBOARD },
      { cardId: solRing.id, zone: Zone.COMMANDER },
    ]);
  });

  it("sums repeated lines into one DeckCard", async () => {
    const deck = await seedModernDeck();
    const bolt = await seedCard({ name: "Lightning Bolt" });

    await importDeck(deck.id, "2 Lightning Bolt\n1 Lightning Bolt");

    expect(await storedCards(deck.id)).toMatchObject([
      { cardId: bolt.id, quantity: 3 },
    ]);
  });

  it("raises the quantity of a Card already in the Deck", async () => {
    const deck = await seedModernDeck();
    const bolt = await seedCard({ name: "Lightning Bolt" });
    await seedDeckCard({ deckId: deck.id, cardId: bolt.id, quantity: 1 });

    await importDeck(deck.id, "2 Lightning Bolt");

    expect(await storedCards(deck.id)).toMatchObject([
      { cardId: bolt.id, quantity: 3 },
    ]);
  });

  it("adds nothing when one of its Cards cannot be stored", async () => {
    const deck = await seedModernDeck();
    await seedCard({ name: "Lightning Bolt" });
    const forest = await seedCard({ name: "Forest", typeLine: "Basic Land" });
    await seedDeckCard({
      deckId: deck.id,
      cardId: forest.id,
      quantity: INT4_MAX,
    });

    await expect(
      importDeck(deck.id, "1 Lightning Bolt\n1 Forest"),
    ).rejects.toThrow();

    expect(await storedCards(deck.id)).toMatchObject([
      { cardId: forest.id, quantity: INT4_MAX },
    ]);
    expect(await prisma.deckRevision.count()).toBe(0);
    expect(invalidatedTags()).toEqual([]);
  });

  it("pins the Printing and finish named on the line", async () => {
    const deck = await seedModernDeck();
    const printing = await seedPrintingOf(
      "Earthbender Ascension",
      "tla",
      "175",
      ["foil", "nonfoil"],
    );

    await importDeck(deck.id, "1 Earthbender Ascension (TLA) 175 *F*");

    expect(await storedCards(deck.id)).toMatchObject([
      { cardId: printing.cardId, printingId: printing.id, isFoil: true },
    ]);
  });

  it("keeps different Printings of a Card on separate rows", async () => {
    const deck = await seedModernDeck();
    const c21 = await seedPrintingOf("Sol Ring", "c21", "263", ["nonfoil"]);
    const cmr = await seedPrintingOf("Sol Ring", "cmr", "472", ["nonfoil"]);

    await importDeck(deck.id, "1 Sol Ring (C21) 263\n1 Sol Ring (CMR) 472");

    expect(await storedCards(deck.id)).toMatchObject([
      { printingId: c21.id, quantity: 1 },
      { printingId: cmr.id, quantity: 1 },
    ]);
  });

  it("keeps foil and nonfoil copies of a Printing on separate rows", async () => {
    const deck = await seedModernDeck();
    const { id: printingId } = await seedPrintingOf("Sol Ring", "c21", "263", [
      "foil",
      "nonfoil",
    ]);

    await importDeck(deck.id, "1 Sol Ring (C21) 263\n1 Sol Ring (C21) 263 *F*");

    expect(await storedCards(deck.id)).toMatchObject([
      { printingId, isFoil: false, quantity: 1 },
      { printingId, isFoil: true, quantity: 1 },
    ]);
  });

  it("raises the quantity of the DeckCard with the same Printing and finish", async () => {
    const deck = await seedModernDeck();
    const { id: printingId, cardId } = await seedPrintingOf(
      "Sol Ring",
      "c21",
      "263",
      ["nonfoil"],
    );
    await seedDeckCard({ deckId: deck.id, cardId, printingId, quantity: 1 });

    await importDeck(deck.id, "2 Sol Ring (C21) 263");

    expect(await storedCards(deck.id)).toMatchObject([
      { printingId, isFoil: false, quantity: 3 },
    ]);
  });

  it("warns about lines that look like Cards but do not parse", async () => {
    const deck = await seedModernDeck();

    const { warnings } = await importDeck(deck.id, "0 Broken Line");

    expect(warnings).toEqual([expect.stringContaining("could not be parsed")]);
    expect(await storedCards(deck.id)).toEqual([]);
  });

  it("warns when the Printing does not come in foil", async () => {
    const deck = await seedModernDeck();
    await seedPrintingOf("Sol Ring", "c21", "263", ["nonfoil"]);

    const { warnings } = await importDeck(deck.id, "1 Sol Ring (C21) 263 *F*");

    expect(warnings).toEqual([expect.stringContaining("Sol Ring")]);
    expect(await storedCards(deck.id)).toMatchObject([{ isFoil: false }]);
  });
});

describe("creating a Deck from a decklist", () => {
  it("stores the Deck with its Cards", async () => {
    const bolt = await seedCard({ name: "Lightning Bolt" });

    const id = await createDeckWithImport({
      name: "Burn",
      format: Format.MODERN,
      visibility: Visibility.PUBLIC,
      importText: "4 Lightning Bolt",
    });

    expect(
      await prisma.deck.findUniqueOrThrow({ where: { id } }),
    ).toMatchObject({
      userId,
      name: "Burn",
      format: Format.MODERN,
      visibility: Visibility.PUBLIC,
      description: null,
    });
    expect(await storedCards(id)).toMatchObject([
      { cardId: bolt.id, quantity: 4, zone: Zone.MAINBOARD },
    ]);
  });

  it("creates an empty Deck and invalidates the Deck lists when the text is empty", async () => {
    const id = await createDeckWithImport({ name: "Empty", importText: "" });

    expect(await storedCards(id)).toEqual([]);
    expect(invalidatedTags()).toEqual(
      expect.arrayContaining(["deck-list", "decks:public", `deck:${id}`]),
    );
  });

  it("creates an empty Deck when no line matches a Card", async () => {
    const id = await createDeckWithImport({
      name: "Test",
      importText: "1 Completely Fake Card",
    });

    expect(
      await prisma.deck.findUniqueOrThrow({ where: { id } }),
    ).toMatchObject({ name: "Test" });
    expect(await storedCards(id)).toEqual([]);
  });

  it.each([
    { name: "a blank name", input: { name: "   ", importText: "" } },
    {
      name: "text over 100,000 characters",
      input: { name: "Deck", importText: "x".repeat(100_001) },
    },
  ])("rejects $name without creating a Deck", async ({ input }) => {
    await expect(createDeckWithImport(input)).rejects.toThrow();

    expect(await prisma.deck.count()).toBe(0);
    expect(invalidatedTags()).toEqual([]);
  });

  it("pins the Printing and finish named on the line", async () => {
    const printing = await seedPrintingOf(
      "Earthbender Ascension",
      "tla",
      "175",
      ["foil", "nonfoil"],
    );

    const id = await createDeckWithImport({
      name: "Avatar deck",
      importText: "1 Earthbender Ascension (TLA) 175 *F*",
    });

    expect(await storedCards(id)).toMatchObject([
      { cardId: printing.cardId, printingId: printing.id, isFoil: true },
    ]);
  });

  it("sums repeated lines into one DeckCard", async () => {
    const bolt = await seedCard({ name: "Lightning Bolt" });

    const id = await createDeckWithImport({
      name: "Burn",
      format: Format.MODERN,
      importText: "1 Lightning Bolt\n3 Lightning Bolt",
    });

    expect(await storedCards(id)).toMatchObject([
      { cardId: bolt.id, quantity: 4 },
    ]);
  });
});
