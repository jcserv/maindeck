import { describe, expect, it } from "vitest";
import { checkLocal, checkSlot, haltReason } from "#cdc/monitoring";
import { emptyState, type CdcState } from "#cdc/state";

const GB = 1024 ** 3;
const slot = {
  confirmedFlushLsn: "0/10",
  walStatus: "reserved",
  retainedWalBytes: 0,
};
const now = new Date("2026-12-24T12:00:00Z");

describe("checkSlot", () => {
  it("alerts above 2 GB of retained WAL, not at it", () => {
    expect(checkSlot({ ...slot, retainedWalBytes: 2 * GB })).toEqual([]);
    expect(
      checkSlot({ ...slot, retainedWalBytes: 2 * GB + 1 }).map((a) => a.check),
    ).toEqual(["retained-wal"]);
  });

  it("alerts on a missing slot and on any status that risks losing WAL", () => {
    expect(checkSlot(null).map((a) => a.check)).toEqual(["slot"]);
    expect(checkSlot({ ...slot, walStatus: "extended" })).toEqual([]);
    expect(
      checkSlot({ ...slot, walStatus: "lost", retainedWalBytes: null }).map(
        (a) => a.check,
      ),
    ).toEqual(["slot"]);
    expect(checkSlot({ ...slot, walStatus: "unreserved" })).toHaveLength(1);
  });
});

describe("checkLocal", () => {
  const healthy: CdcState = {
    ...emptyState,
    lastCompletedDrain: {
      startedAt: "2026-12-24T11:00:00Z",
      endedAt: "2026-12-24T11:01:00Z",
    },
    lastAttempt: {
      startedAt: "2026-12-24T11:00:00Z",
      endedAt: "2026-12-24T11:01:00Z",
      outcome: "completed",
      fence: { id: "1", lsn: "0/10" },
      error: null,
      alerts: [],
    },
  };
  const failed: CdcState = {
    ...healthy,
    lastAttempt: {
      startedAt: "2026-12-24T11:50:00Z",
      endedAt: "2026-12-24T11:51:00Z",
      outcome: "failed",
      fence: null,
      error: "boom",
      alerts: [],
    },
  };
  const check = (state: CdcState, cycleRunning = false) =>
    checkLocal({ mode: "drain", state, now, cycleRunning }).map((a) => a.check);

  it("is quiet when the last drain is recent and clean", () => {
    expect(check(healthy)).toEqual([]);
  });

  it("alerts when the last completed drain is over 30 hours old or absent", () => {
    const at = (endedAt: string) => ({
      ...healthy,
      lastCompletedDrain: { startedAt: endedAt, endedAt },
    });
    expect(check(at("2026-12-23T06:00:00Z"))).toEqual([]);
    expect(check(at("2026-12-23T05:59:59Z"))).toEqual(["last-drain"]);
    expect(check(emptyState)).toEqual(["last-drain"]);
  });

  it("clears a failure once a later cycle found nothing to drain", () => {
    expect(check(failed)).toEqual(["cycle"]);
    expect(
      check({ ...failed, lastSkippedAt: "2026-12-24T11:59:00Z" }),
    ).toEqual([]);
    expect(
      check({ ...failed, lastSkippedAt: "2026-12-24T11:40:00Z" }),
    ).toEqual(["cycle"]);
  });

  it("says how to resume once three cycles in a row have failed", () => {
    expect(check({ ...failed, consecutiveFailures: 2 })).toEqual(["cycle"]);
    expect(check({ ...failed, consecutiveFailures: 3 })).toEqual([
      "halted",
      "cycle",
    ]);
    const killed: CdcState = {
      ...failed,
      consecutiveFailures: 3,
      lastAttempt: { ...failed.lastAttempt!, outcome: "running", error: null },
    };
    expect(haltReason(killed)).toMatch(/died.*pnpm cdc:resume/);
  });

  it("treats an unfinished attempt as a failure only when no cycle is alive", () => {
    const unfinished: CdcState = {
      ...healthy,
      lastAttempt: {
        startedAt: "2026-12-24T11:50:00Z",
        endedAt: null,
        outcome: "running",
        fence: null,
        error: null,
        alerts: [],
      },
    };
    expect(check(unfinished, true)).toEqual([]);
    expect(check(unfinished)).toEqual(["cycle"]);
  });

  it("repeats source alerts recorded by the last cycle", () => {
    const alert = { check: "retained-wal" as const, message: "3 GB" };
    expect(
      check({
        ...healthy,
        lastAttempt: { ...healthy.lastAttempt!, alerts: [alert] },
      }),
    ).toEqual(["retained-wal"]);
  });

  it("only alerts on a failed Debezium in daemon mode", () => {
    const daemon = (debeziumFailure: string | null) =>
      checkLocal({
        mode: "daemon",
        state: emptyState,
        now,
        debeziumFailure,
      });
    expect(daemon("Debezium stopped streaming")).toEqual([
      { check: "debezium", message: "Debezium stopped streaming" },
    ]);
    expect(daemon(null)).toEqual([]);
  });
});
