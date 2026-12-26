import { describe, expect, it } from "vitest";
import { parseMoxfieldDeckId } from "../url";

describe("parseMoxfieldDeckId", () => {
  it("extracts the id, ignoring the www prefix, query and whitespace", () => {
    expect(parseMoxfieldDeckId("  https://www.moxfield.com/decks/1bBKr?tab=primer  ")).toBe(
      "1bBKr",
    );
  });

  it("returns null for other hosts, non-deck paths and non-URLs", () => {
    expect(parseMoxfieldDeckId("https://archidekt.com/decks/123")).toBeNull();
    expect(parseMoxfieldDeckId("https://moxfield.com/users/someone")).toBeNull();
    expect(parseMoxfieldDeckId("https://moxfield.com/decks/")).toBeNull();
    expect(parseMoxfieldDeckId("not-a-url")).toBeNull();
  });
});
