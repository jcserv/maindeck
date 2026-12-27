import { describe, expect, it } from "vitest";
import { parseOtlpKeyValues } from "../otlp";

describe("parseOtlpKeyValues", () => {
  it("keeps a value that itself contains an equals sign", () => {
    expect(parseOtlpKeyValues("authorization=Bearer abc==")).toEqual({
      authorization: "Bearer abc==",
    });
  });

  it("percent-decodes values and trims whitespace around pairs", () => {
    expect(
      parseOtlpKeyValues(" authorization=Bearer%20abc , x-team = deck "),
    ).toEqual({ authorization: "Bearer abc", "x-team": "deck" });
  });

  it("keeps a value with a malformed percent escape as written", () => {
    expect(parseOtlpKeyValues("note=100%")).toEqual({ note: "100%" });
  });

  it("skips pairs without a key or without an equals sign", () => {
    expect(parseOtlpKeyValues("=orphan, =blank,,bare,a=1")).toEqual({ a: "1" });
  });

  it("returns no pairs for an unset or blank value", () => {
    expect(parseOtlpKeyValues(undefined)).toEqual({});
    expect(parseOtlpKeyValues("  ")).toEqual({});
  });
});
