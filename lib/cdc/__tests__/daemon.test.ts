import { beforeEach, describe, expect, it } from "vitest";
import { runDaemon } from "#cdc/daemon";
import type { Alert } from "#cdc/state";
import { FakeWorld } from "./fakes";

describe("runDaemon", () => {
  let world: FakeWorld;
  let alerts: Alert[];

  beforeEach(() => {
    world = new FakeWorld();
    alerts = [];
  });

  const daemon = () =>
    runDaemon({
      clock: world.clock,
      debezium: world.debezium,
      store: world.store,
      openSource: world.openSource,
      signal: world.controller.signal,
      onAlert: (alert) => alerts.push(alert),
    });

  it("fences every five minutes and stops Debezium on a signal", async () => {
    const start = world.time;
    let sleeps = 0;
    world.onSleep = () => {
      sleeps += 1;
      if (sleeps === 3) world.controller.abort(new Error("SIGINT"));
    };
    await daemon();
    expect(world.events.filter((e) => e === "fence")).toHaveLength(3);
    expect(world.time - start).toBe(15 * 60_000);
    expect(world.events.at(-1)).toBe("stop");
    expect(world.state.lastFence).toMatchObject({ id: "3" });
  });

  it("allows the slot to be missing only for the first five minutes", async () => {
    world.slot = null;
    const start = world.time;
    world.onSleep = () => {
      if (world.time - start < 5 * 60_000) expect(alerts).toEqual([]);
      if (world.time - start > 5 * 60_000) world.controller.abort();
    };
    await daemon();
    expect(alerts.map((a) => a.check)).toEqual(["slot"]);
    expect(world.state.slotSeen).toBe(false);
  });

  it("records a new slot within seconds, so an early failure still guards it", async () => {
    world.slot = null;
    let sleeps = 0;
    world.onSleep = () => {
      sleeps += 1;
      if (sleeps === 1) world.confirm(105);
      if (sleeps === 2) world.running = false;
    };
    const start = world.time;
    await expect(daemon()).rejects.toThrow(/not running/);
    expect(world.state.slotSeen).toBe(true);
    expect(world.time - start).toBeLessThan(6 * 60_000);
    world.slot = null;
    await expect(daemon()).rejects.toThrow(/Full Re-snapshot/);
  });

  it("asks for a snapshot until a fence written after the slot existed is confirmed", async () => {
    let sleeps = 0;
    world.onSleep = () => {
      sleeps += 1;
      if (sleeps === 1) world.confirm(109);
      if (sleeps === 2) {
        expect(world.state.snapshotCompleted).toBe(false);
        world.confirm(110);
      }
      if (sleeps === 3) world.controller.abort();
    };
    await daemon();
    expect(world.snapshotMode).toBe("initial");
    expect(world.state.snapshotCompleted).toBe(true);

    world.controller = new AbortController();
    world.onSleep = () => world.controller.abort();
    await daemon();
    expect(world.snapshotMode).toBe("no_data");
  });

  it("refuses to start when a slot that streamed before is gone", async () => {
    world.completedDrain("2026-12-24T11:50:00Z");
    world.slot = null;
    await expect(daemon()).rejects.toThrow(/Full Re-snapshot/);
    expect(world.events).not.toContain("start");
  });

  it("stops Debezium instead of spinning when the timer itself fails", async () => {
    world.onSleep = () => {
      throw new Error("timer broke");
    };
    await expect(daemon()).rejects.toThrow("timer broke");
    expect(world.events.at(-1)).toBe("stop");
  });

  it("fails when Debezium is no longer running", async () => {
    world.onSleep = () => {
      world.running = false;
    };
    await expect(daemon()).rejects.toThrow(/not running/);
  });
});
