import { describe, expect, it } from "vitest";
import { redactUrlParams } from "../redact";

describe("redactUrlParams", () => {
  it("replaces the value of a named query parameter and keeps the rest of the URL", () => {
    expect(
      redactUrlParams("https://maindeck.test/api/auth/verify-email?token=abc123&next=%2Fdecks#form", [
        "token",
      ]),
    ).toBe("https://maindeck.test/api/auth/verify-email?token=REDACTED&next=%2Fdecks#form");
  });

  it("replaces the value of a named parameter carried in the fragment", () => {
    expect(redactUrlParams("https://maindeck.test/reset-password#token=abc123", ["token"])).toBe(
      "https://maindeck.test/reset-password#token=REDACTED",
    );
  });

  it("redacts a relative URL without making it absolute", () => {
    expect(redactUrlParams("/reset-password#token=abc123", ["token"])).toBe(
      "/reset-password#token=REDACTED",
    );
  });

  it("redacts every occurrence of a repeated parameter", () => {
    expect(redactUrlParams("/x?token=a&token=b", ["token"])).toBe("/x?token=REDACTED");
  });

  it("returns a URL with no named parameter byte for byte", () => {
    const url = "/decks/explore?q=sol ring&sort=price#top";
    expect(redactUrlParams(url, ["token"])).toBe(url);
  });
});
