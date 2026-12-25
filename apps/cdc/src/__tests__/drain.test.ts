import { beforeEach, describe, expect, it } from "vitest";
import type { EndpointActivity } from "#cdc/gate";
import { runCycle } from "#cdc/drain";
import { emptyState } from "#cdc/state";
import { FakeWorld } from "./fakes";

const MINUTE = 60_000;

describe("runCycle", () => {
  let world: FakeWorld;
  let activity: EndpointActivity | null;

  beforeEach(() => {
    world = new FakeWorld();
    world.completedDrain("2026-12-24T11:50:00Z");
    activity = null;
  });

  const cycle = () =>
    runCycle({
      clock: world.clock,
      debezium: world.debezium,
      store: world.store,
      openSource: world.openSource,
      activity,
      signal: world.controller.signal,
      log: () => {},
    });

  const gateSeeing = (lastActive: string): EndpointActivity => ({
    marginMs: MINUTE,
    lastActiveAt: async () => new Date(lastActive),
  });

  it("does not touch Postgres or Debezium when the gate finds no activity", async () => {
    activity = gateSeeing("2026-12-24T11:50:30Z");
    expect(await cycle()).toMatchObject({ kind: "skipped" });
    expect(world.events).toEqual([]);
    expect(world.state.lastSkippedAt).toBe("2026-12-24T12:00:00.000Z");
  });

  it("stops only once the slot has confirmed the fence", async () => {
    const positions = [109, 110];
    world.onSleep = () => world.confirm(positions.shift() ?? 110);
    const result = await cycle();
    expect(result).toMatchObject({
      kind: "drained",
      fence: { id: "1", lsn: "0/6E" },
      alerts: [],
    });
    expect(positions).toEqual([]);
    expect(world.events[1]).toBe("fence");
    expect(world.events.slice(-2)).toEqual(["stop", "close"]);
    expect(world.state).toMatchObject({
      lastFence: { id: "1" },
      lastAttempt: { outcome: "completed" },
      lastCompletedDrain: { startedAt: "2026-12-24T12:00:00.000Z" },
    });
  });

  it("writes a row after the fence, because Debezium confirms one commit behind", async () => {
    world.onSleep = () => world.confirm(world.wal - 10);
    expect(await cycle()).toMatchObject({ kind: "drained" });
  });

  it("fences a first run only after the slot exists, so the snapshot is not cut short", async () => {
    world.state = { ...world.state, lastCompletedDrain: null, slotSeen: false };
    world.slot = null;
    let sleeps = 0;
    world.onSleep = () => {
      sleeps += 1;
      if (sleeps === 1) {
        expect(world.events).not.toContain("fence");
        world.confirm(105);
      }
      if (sleeps === 5) world.confirm(200);
    };
    expect(await cycle()).toMatchObject({ kind: "drained" });
    expect(sleeps).toBe(5);
  });

  it("stops and reports a cycle that passes 15 minutes", async () => {
    await expect(cycle()).rejects.toThrow(/15 minutes/);
    expect(world.events.slice(-2)).toEqual(["stop", "close"]);
    expect(world.state.lastAttempt).toMatchObject({ outcome: "capped" });
    expect(world.state.lastCompletedDrain?.endedAt).toBe(
      "2026-12-24T11:50:00Z",
    );
  });

  it("gives the first run, which carries the snapshot, two hours", async () => {
    world.state = { ...world.state, lastCompletedDrain: null };
    const start = world.time;
    world.onSleep = () => {
      if (world.time - start > 40 * MINUTE) world.confirm(10_000);
    };
    expect(await cycle()).toMatchObject({ kind: "drained" });
  });

  it("stops a first run that never finishes", async () => {
    world.state = { ...world.state, lastCompletedDrain: null };
    await expect(cycle()).rejects.toThrow(/120 minutes/);
  });

  it.each([
    ["exits", () => (world.running = false), /not running/],
    [
      "stops streaming in a running container",
      () => (world.engineFailure = "Debezium stopped streaming: bad type"),
      /stopped streaming: bad type/,
    ],
  ])("fails promptly when Debezium %s", async (_case, fail, message) => {
    const start = world.time;
    world.onSleep = fail;
    await expect(cycle()).rejects.toThrow(message);
    expect(world.time - start).toBeLessThan(MINUTE);
    expect(world.events.slice(-2)).toEqual(["stop", "close"]);
    expect(world.state).toMatchObject({
      consecutiveFailures: 1,
      lastAttempt: { outcome: "failed" },
    });
  });

  it("stops Debezium when start fails part way or a signal arrives", async () => {
    world.startError = new Error("compose failed");
    await expect(cycle()).rejects.toThrow("compose failed");
    expect(world.events.slice(-2)).toEqual(["stop", "close"]);

    world.startError = null;
    world.events = [];
    world.onSleep = () => world.controller.abort(new Error("SIGTERM"));
    await expect(cycle()).rejects.toThrow("SIGTERM");
    expect(world.events.slice(-2)).toEqual(["stop", "close"]);
    expect(world.state.lastAttempt).toMatchObject({
      outcome: "failed",
      error: "SIGTERM",
    });
  });

  it("reports both the original error and a failure to stop", async () => {
    world.startError = new Error("compose failed");
    world.stopError = new Error("still running");
    await expect(cycle()).rejects.toThrow(/compose failed.*still running/);
  });

  it("does not count a drain as completed when Debezium cannot be stopped", async () => {
    world.confirm(10_000);
    world.stopError = new Error("still running");
    await expect(cycle()).rejects.toThrow("still running");
    expect(world.state.lastCompletedDrain?.endedAt).toBe(
      "2026-12-24T11:50:00Z",
    );
  });

  it("refuses to start on a lost slot, because Debezium would resume with a gap", async () => {
    world.slot = null;
    await expect(cycle()).rejects.toThrow(/Full Re-snapshot/);
    world.slot = {
      confirmedFlushLsn: "0/10",
      walStatus: "lost",
      retainedWalBytes: null,
    };
    await expect(cycle()).rejects.toThrow(/Full Re-snapshot/);
    expect(world.events).not.toContain("start");
  });

  it("completes the drain but returns source alerts", async () => {
    world.onSleep = () => {
      world.slot = {
        confirmedFlushLsn: "0/FFFF",
        walStatus: "unreserved",
        retainedWalBytes: 0,
      };
    };
    const result = await cycle();
    expect(result).toMatchObject({ alerts: [{ check: "slot" }] });
    expect(world.state.lastAttempt).toMatchObject({
      outcome: "completed",
      alerts: [{ check: "slot" }],
    });
  });

  it("halts after three failed cycles, counting one that died mid-run", async () => {
    world.startError = new Error("compose failed");
    await expect(cycle()).rejects.toThrow("compose failed");

    const write = world.store.write;
    world.store.write = async (state) => {
      if (state.lastAttempt?.outcome === "failed") throw new Error("killed");
      await write(state);
    };
    await expect(cycle()).rejects.toThrow("killed");
    expect(world.state.lastAttempt).toMatchObject({ outcome: "running" });
    world.store.write = write;

    await expect(cycle()).rejects.toThrow("compose failed");
    world.startError = null;
    world.events = [];
    const halted = world.state;
    await expect(cycle()).rejects.toThrow(
      /halted.*compose failed.*pnpm cdc:resume/,
    );
    expect(world.events).toEqual([]);
    expect(world.state).toEqual(halted);
  });

  it("clears the failure count on a drain but not on a gate skip", async () => {
    world.state = { ...world.state, consecutiveFailures: 2 };
    activity = gateSeeing("2026-12-24T11:50:30Z");
    await cycle();
    expect(world.state.consecutiveFailures).toBe(2);

    activity = null;
    world.confirm(10_000);
    await cycle();
    expect(world.state.consecutiveFailures).toBe(0);
  });

  it("refuses to restart when a failed first run created a slot that is now gone", async () => {
    world.state = emptyState;
    world.slot = null;
    world.onSleep = () => {
      world.confirm(105);
      world.running = false;
    };
    await expect(cycle()).rejects.toThrow(/not running/);
    world.slot = null;
    world.events = [];
    await expect(cycle()).rejects.toThrow(/Full Re-snapshot/);
    expect(world.events).not.toContain("start");
  });

  it("refuses to repeat a snapshot that was interrupted after the slot existed", async () => {
    world.state = emptyState;
    world.onSleep = () => (world.running = false);
    await expect(cycle()).rejects.toThrow(/not running/);
    world.events = [];
    await expect(cycle()).rejects.toThrow(/snapshot did not complete.*Full Re-snapshot/);
    expect(world.events).not.toContain("start");
  });

  it("asks for a snapshot until a drain has completed, and never again", async () => {
    world.state = emptyState;
    world.slot = null;
    world.startError = new Error("compose failed");
    await expect(cycle()).rejects.toThrow("compose failed");
    world.startError = null;
    world.confirm(10_000);
    await cycle();
    expect(world.snapshotMode).toBe("initial");
    await cycle();
    expect(world.snapshotMode).toBe("no_data");
  });

  it("drains again when a write landed behind the fence, then lets the source sleep", async () => {
    activity = gateSeeing("2026-12-24T11:55:00Z");
    world.confirm(10_000);
    world.readPendingTables = async () => {
      expect(world.events.at(-1)).toBe("stop");
      return ["public.card"];
    };
    await cycle();
    expect(world.state.pendingTables).toEqual(["public.card"]);

    world.time += 10 * MINUTE;
    world.readPendingTables = async () => [];
    expect(await cycle()).toMatchObject({ kind: "drained" });

    world.time += 10 * MINUTE;
    expect(await cycle()).toMatchObject({ kind: "skipped" });
  });

  it("waits for Debezium's connection to release the slot, up to the cap", async () => {
    world.confirm(10_000);
    let asked = 0;
    world.readPendingTables = async () => {
      asked += 1;
      return asked < 3 ? null : ["public.card"];
    };
    await cycle();
    expect(world.state.pendingTables).toEqual(["public.card"]);

    world.readPendingTables = async () => null;
    await expect(cycle()).rejects.toThrow(/15 minutes/);
    expect(world.events.at(-1)).toBe("close");
  });

  it("never halts on failures before the source connection opens", async () => {
    activity = {
      marginMs: MINUTE,
      lastActiveAt: async () => {
        throw new Error("offline");
      },
    };
    for (let i = 0; i < 4; i += 1) {
      await expect(cycle()).rejects.toThrow("offline");
    }
    activity = null;
    world.connectError = new Error("ECONNREFUSED");
    for (let i = 0; i < 4; i += 1) {
      await expect(cycle()).rejects.toThrow("ECONNREFUSED");
    }
    expect(world.state.consecutiveFailures).toBe(0);
    expect(world.state.lastAttempt).toMatchObject({ outcome: "failed" });
  });

  it("counts a failure right after the source connection opens", async () => {
    world.slot = null;
    await expect(cycle()).rejects.toThrow(/Full Re-snapshot/);
    expect(world.events).not.toContain("start");
    expect(world.state.consecutiveFailures).toBe(1);
  });

  it("records the source columns before the fence, and drains even when they are unreadable", async () => {
    world.confirm(10_000);
    const read = world.readCapturedTables;
    world.readCapturedTables = async () => {
      expect(world.events).not.toContain("fence");
      return read();
    };
    await cycle();
    expect(world.state.sourceSchema?.tables).toEqual(await read());

    world.readCapturedTables = async () => {
      throw new Error("denied");
    };
    expect(await cycle()).toMatchObject({
      kind: "drained",
      alerts: [{ check: "columns", message: expect.stringContaining("denied") }],
    });
    expect(world.state.sourceSchema).toBeNull();
  });

  it("records a gate error as a failed cycle", async () => {
    activity = {
      marginMs: MINUTE,
      lastActiveAt: async () => {
        throw "Neon is down";
      },
    };
    await expect(cycle()).rejects.toBe("Neon is down");
    expect(world.events).toEqual([]);
    expect(world.state.lastAttempt).toMatchObject({
      outcome: "failed",
      error: "Neon is down",
    });
  });
});
