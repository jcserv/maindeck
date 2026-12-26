import { describe, expect, it } from "vitest";
import { assertNever } from "../assert";

describe("assertNever", () => {
  it("throws with the serialized value when called at runtime", () => {
    // Cast to never to simulate calling from a switch default branch that
    // TypeScript considers unreachable in a fully exhaustive switch.
    expect(() => assertNever("unexpected" as never)).toThrow(
      "Unhandled variant",
    );
  });

  it("includes the value in the error message", () => {
    expect(() => assertNever({ type: "unknown" } as never)).toThrow(
      '{"type":"unknown"}',
    );
  });
});
