import { describe, expect, it } from "vitest";
import { redactQueryParams } from "../redact";

describe("redactQueryParams", () => {
  it("replaces the value of a named parameter and keeps the rest of the URL", () => {
    expect(
      redactQueryParams("https://maindeck.test/reset-password?token=abc123&next=%2Fdecks#form", [
        "token",
      ]),
    ).toBe("https://maindeck.test/reset-password?token=REDACTED&next=%2Fdecks#form");
  });

  it("redacts a relative URL without making it absolute", () => {
    expect(redactQueryParams("/reset-password?token=abc123", ["token"])).toBe(
      "/reset-password?token=REDACTED",
    );
  });

  it("redacts every occurrence of a repeated parameter", () => {
    expect(redactQueryParams("/x?token=a&token=b", ["token"])).toBe("/x?token=REDACTED");
  });

  it("returns a URL with no named parameter byte for byte", () => {
    const url = "/decks/explore?q=sol ring&sort=price#top";
    expect(redactQueryParams(url, ["token"])).toBe(url);
  });

  it("ignores a parameter name that only appears in the fragment", () => {
    const url = "/decks#?token=abc123";
    expect(redactQueryParams(url, ["token"])).toBe(url);
  });
});
