import { describe, expect, it } from "vitest";
import { parseArchidektDeckId } from "../url";

describe("parseArchidektDeckId", () => {
  it("extracts the numeric id, ignoring the www prefix, slug and whitespace", () => {
    expect(parseArchidektDeckId("  https://www.archidekt.com/decks/10009033/deck-name  ")).toBe(
      "10009033",
    );
  });

  it("returns null for other hosts, non-deck paths and non-URLs", () => {
    expect(parseArchidektDeckId("https://moxfield.com/decks/123")).toBeNull();
    expect(parseArchidektDeckId("https://archidekt.com/user/profile")).toBeNull();
    expect(parseArchidektDeckId("https://archidekt.com/decks/not-a-number")).toBeNull();
    expect(parseArchidektDeckId("not-a-url")).toBeNull();
  });
});
