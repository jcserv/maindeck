import { prisma } from "@maindeck/db";
import {
  DeckKind,
  Format,
  Visibility,
} from "@maindeck/db/generated/prisma/enums";
import { seedDeck } from "@maindeck/lib/__tests__/integration/fixtures";
import { beforeEach, describe, expect, it } from "vitest";
import {
  invalidatedTags,
  signInNewUser,
} from "../../../__tests__/integration/request";
import {
  createDeck,
  deleteDeck,
  updateDeck,
  updateDeckDescription,
  updateDeckManualBracket,
  updateDeckName,
  updateDeckVisibility,
} from "../../crud";

function form(entries: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
}

function storedDeck(id: string) {
  return prisma.deck.findUnique({ where: { id } });
}

describe("creating a Deck", () => {
  it("stores the trimmed fields for the signed-in user and invalidates the Deck lists", async () => {
    const user = await signInNewUser();

    const id = await createDeck(
      form({
        name: "  My Deck  ",
        format: Format.COMMANDER,
        visibility: Visibility.PRIVATE,
        description: "scratch notes",
      }),
    );

    expect(await storedDeck(id)).toMatchObject({
      userId: user.id,
      name: "My Deck",
      format: Format.COMMANDER,
      visibility: Visibility.PRIVATE,
      description: "scratch notes",
    });
    expect(invalidatedTags()).toEqual(["deck-list", "decks:public"]);
  });

  it("names the Deck 'Untitled Deck' when the name is blank", async () => {
    await signInNewUser();

    const id = await createDeck(
      form({
        name: "   ",
        format: Format.COMMANDER,
        visibility: Visibility.PRIVATE,
      }),
    );

    expect(await storedDeck(id)).toMatchObject({ name: "Untitled Deck" });
  });

  it("falls back to a private Commander Deck for unknown Format and Visibility", async () => {
    await signInNewUser();

    const id = await createDeck(
      form({ name: "Deck", format: "GARBAGE", visibility: "WHATEVER" }),
    );

    expect(await storedDeck(id)).toMatchObject({
      format: Format.COMMANDER,
      visibility: Visibility.PRIVATE,
    });
  });

  it("rejects a name over 100 characters", async () => {
    await signInNewUser();

    await expect(
      createDeck(
        form({
          name: "x".repeat(101),
          format: Format.COMMANDER,
          visibility: Visibility.PRIVATE,
        }),
      ),
    ).rejects.toThrow();

    expect(await prisma.deck.count()).toBe(0);
    expect(invalidatedTags()).toEqual([]);
  });

  it("sends a signed-out visitor to sign in", async () => {
    await expect(
      createDeck(
        form({
          name: "Deck",
          format: Format.COMMANDER,
          visibility: Visibility.PRIVATE,
        }),
      ),
    ).rejects.toThrow("NEXT_REDIRECT:/sign-in");

    expect(await prisma.deck.count()).toBe(0);
  });
});

describe("someone else's Deck", () => {
  const edits = form({
    name: "Renamed",
    format: Format.STANDARD,
    visibility: Visibility.PUBLIC,
  });

  it.each([
    { name: "updateDeck", act: (id: string) => updateDeck(id, edits) },
    { name: "updateDeckName", act: (id: string) => updateDeckName(id, "Mine") },
    {
      name: "updateDeckDescription",
      act: (id: string) => updateDeckDescription(id, "notes"),
    },
    {
      name: "updateDeckVisibility",
      act: (id: string) => updateDeckVisibility(id, Visibility.PUBLIC),
    },
    {
      name: "updateDeckManualBracket",
      act: (id: string) => updateDeckManualBracket(id, 2),
    },
    { name: "deleteDeck", act: (id: string) => deleteDeck(id) },
  ])("is not found by $name and stays unchanged", async ({ act }) => {
    const deck = await seedDeck();
    await signInNewUser();

    await expect(act(deck.id)).rejects.toThrow("NEXT_NOT_FOUND");

    expect(await storedDeck(deck.id)).toEqual(deck);
    expect(invalidatedTags()).toEqual([]);
  });

  it("answers the same way when the Deck does not exist", async () => {
    await signInNewUser();

    await expect(updateDeck("missing-deck", edits)).rejects.toThrow(
      "NEXT_NOT_FOUND",
    );

    expect(await prisma.deck.count()).toBe(0);
  });
});

describe("editing an owned Deck", () => {
  let userId: string;

  beforeEach(async () => {
    userId = (await signInNewUser()).id;
  });

  it("stores every submitted field, with an empty description cleared", async () => {
    const deck = await seedDeck({ userId, description: "old notes" });

    await updateDeck(
      deck.id,
      form({
        name: "Renamed",
        format: Format.STANDARD,
        visibility: Visibility.PUBLIC,
        description: "",
      }),
    );

    expect(await storedDeck(deck.id)).toMatchObject({
      name: "Renamed",
      format: Format.STANDARD,
      visibility: Visibility.PUBLIC,
      description: null,
    });
    expect(invalidatedTags()).toEqual(
      expect.arrayContaining(["deck-list", "decks:public", `deck:${deck.id}`]),
    );
  });

  it("keeps the name when none is submitted", async () => {
    const deck = await seedDeck({ userId, name: "Original" });

    await updateDeck(
      deck.id,
      form({ format: Format.STANDARD, visibility: Visibility.PRIVATE }),
    );

    expect(await storedDeck(deck.id)).toMatchObject({
      name: "Original",
      format: Format.STANDARD,
    });
  });

  it("stores a trimmed name", async () => {
    const deck = await seedDeck({ userId });

    await updateDeckName(deck.id, "  Renamed  ");

    expect(await storedDeck(deck.id)).toMatchObject({ name: "Renamed" });
    expect(invalidatedTags()).toEqual([
      "deck-list",
      "decks:public",
      `deck:${deck.id}`,
    ]);
  });

  it("clears the description when it is blank", async () => {
    const deck = await seedDeck({ userId, description: "old notes" });

    await updateDeckDescription(deck.id, "   ");

    expect(await storedDeck(deck.id)).toMatchObject({ description: null });
    expect(invalidatedTags()).toContain(`deck:${deck.id}`);
  });

  it("stores a bracket override and can clear it again", async () => {
    const deck = await seedDeck({ userId });

    await updateDeckManualBracket(deck.id, 3);

    expect(await storedDeck(deck.id)).toMatchObject({ manualBracket: 3 });
    expect(invalidatedTags()).toEqual([
      "deck-list",
      "decks:public",
      `deck:${deck.id}`,
    ]);

    await updateDeckManualBracket(deck.id, null);

    expect(await storedDeck(deck.id)).toMatchObject({ manualBracket: null });
  });

  it.each([
    {
      name: "an empty name",
      act: (id: string) => updateDeckName(id, "   "),
    },
    {
      name: "a name over 100 characters",
      act: (id: string) => updateDeckName(id, "x".repeat(101)),
    },
    {
      name: "a description over 2000 characters",
      act: (id: string) => updateDeckDescription(id, "x".repeat(2001)),
    },
    {
      name: "an unknown Visibility",
      act: (id: string) => updateDeckVisibility(id, "BOGUS" as Visibility),
    },
    {
      name: "a bracket out of range",
      act: (id: string) => updateDeckManualBracket(id, 7),
    },
  ])("rejects $name and leaves the Deck unchanged", async ({ act }) => {
    const deck = await seedDeck({ userId });

    await expect(act(deck.id)).rejects.toThrow();

    expect(await storedDeck(deck.id)).toEqual(deck);
    expect(invalidatedTags()).toEqual([]);
  });

  const viaForm = (id: string, visibility: Visibility) =>
    updateDeck(id, form({ name: "Deck", format: Format.STANDARD, visibility }));

  it.each([
    { via: "updateDeck", act: viaForm, from: "PRIVATE", to: "PUBLIC" },
    { via: "updateDeck", act: viaForm, from: "PUBLIC", to: "PRIVATE" },
    {
      via: "updateDeckVisibility",
      act: updateDeckVisibility,
      from: "PRIVATE",
      to: "PUBLIC",
    },
    {
      via: "updateDeckVisibility",
      act: updateDeckVisibility,
      from: "PUBLIC",
      to: "UNLISTED",
    },
  ] as const)(
    "invalidates public Deck lists when $via takes it from $from to $to",
    async ({ act, from, to }) => {
      const deck = await seedDeck({ userId, visibility: from });

      await act(deck.id, to);

      expect(await storedDeck(deck.id)).toMatchObject({ visibility: to });
      expect(invalidatedTags()).toEqual([
        "deck-list",
        `deck:${deck.id}`,
        "decks:public",
        `decks:user:${userId}:public`,
      ]);
    },
  );

  it.each([
    { via: "updateDeck", act: viaForm, to: "PRIVATE" },
    { via: "updateDeckVisibility", act: updateDeckVisibility, to: "UNLISTED" },
  ] as const)(
    "leaves public Deck lists cached when $via takes it from PRIVATE to $to",
    async ({ act, to }) => {
      const deck = await seedDeck({ userId, visibility: "PRIVATE" });

      await act(deck.id, to);

      expect(await storedDeck(deck.id)).toMatchObject({ visibility: to });
      expect(invalidatedTags()).toEqual(["deck-list", `deck:${deck.id}`]);
    },
  );
});

describe("deleting an owned Deck", () => {
  it.each([
    { kind: DeckKind.DECK, path: "/decks" },
    { kind: DeckKind.PACKAGE, path: "/packages" },
  ])("of kind $kind removes it and returns to $path", async ({ kind, path }) => {
    const user = await signInNewUser();
    const deck = await seedDeck({ userId: user.id, kind });

    await expect(deleteDeck(deck.id)).rejects.toThrow(
      new Error(`NEXT_REDIRECT:${path}`),
    );

    expect(await storedDeck(deck.id)).toBeNull();
    expect(invalidatedTags()).toEqual([
      "deck-list",
      "decks:public",
      `deck:${deck.id}`,
    ]);
  });
});
