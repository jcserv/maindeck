import { describe, expect, it } from "vitest";
import { decideGate } from "#cdc/gate";

const lastDrainEndedAt = new Date("2026-12-24T12:00:00Z");
const marginMs = 60_000;

function decide(
  lastActive: string | Error,
  now = "2026-12-24T12:10:00Z",
  pendingTables: string[] = [],
) {
  return decideGate({
    now: new Date(now),
    lastDrainEndedAt,
    pendingTables,
    activity: {
      marginMs,
      lastActiveAt: async () => {
        if (lastActive instanceof Error) throw lastActive;
        return new Date(lastActive);
      },
    },
  });
}

describe("decideGate", () => {
  it("attributes activity up to the margin to the drain itself", async () => {
    expect((await decide("2026-12-24T12:01:00Z")).run).toBe(false);
    expect((await decide("2026-12-24T12:01:00.001Z")).run).toBe(true);
  });

  it("forces a drain at 24 hours even when the activity source is down", async () => {
    const down = new Error("down");
    expect((await decide(down, "2026-12-25T12:00:00Z")).run).toBe(true);
    await expect(decide(down, "2026-12-25T11:59:59Z")).rejects.toThrow("down");
  });

  it("runs for changes the last drain left behind without asking Neon", async () => {
    const decision = await decide(new Error("down"), undefined, [
      "public.card",
    ]);
    expect(decision).toMatchObject({
      run: true,
      reason: expect.stringContaining("public.card"),
    });
  });

  it("runs when no drain has ever completed", async () => {
    const decision = await decideGate({
      now: new Date(),
      lastDrainEndedAt: null,
      pendingTables: [],
      activity: {
        marginMs,
        lastActiveAt: async () => new Date(0),
      },
    });
    expect(decision.run).toBe(true);
  });

  it("always passes for a source without an activity gate", async () => {
    const decision = await decideGate({
      now: new Date("2026-12-24T12:00:01Z"),
      lastDrainEndedAt,
      pendingTables: [],
      activity: null,
    });
    expect(decision.run).toBe(true);
  });
});
