import { describe, expect, it } from "vitest";
import { parseLsn } from "#cdc/lsn";

describe("parseLsn", () => {
  it("orders by the full 64-bit value rather than as text", () => {
    expect(parseLsn("10/0") > parseLsn("9/FFFFFFFF")).toBe(true);
    expect(parseLsn("0/A000000") > parseLsn("0/9FFFFFF")).toBe(true);
    expect(parseLsn("1/0") - parseLsn("0/FFFFFFFF")).toBe(BigInt(1));
  });

  it("keeps precision above 2^53", () => {
    expect(
      parseLsn("FFFFFFFF/FFFFFFFF") - parseLsn("FFFFFFFF/FFFFFFFE"),
    ).toBe(BigInt(1));
  });

  it.each(["", "16B3748", "0/", "0/XYZ", "0/123456789"])(
    "rejects %j",
    (text) => {
      expect(() => parseLsn(text)).toThrow(/Invalid LSN/);
    },
  );
});
