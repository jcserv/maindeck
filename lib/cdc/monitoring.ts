import { errorMessage } from "#cdc/runtime";
import type { SlotStatus, SourceSession } from "#cdc/source";
import type { Alert, CdcState, SourceSchema } from "#cdc/state";

const MAX_RETAINED_WAL_BYTES = 2 * 1024 ** 3;
const MAX_DRAIN_AGE_MS = 30 * 60 * 60 * 1000;
const MAX_CONSECUTIVE_FAILURES = 3;
const HEALTHY_WAL_STATUSES = ["reserved", "extended"];

export async function readSourceSchema(
  source: SourceSession,
  now: Date,
): Promise<{ sourceSchema: SourceSchema | null; alerts: Alert[] }> {
  try {
    const tables = await source.readCapturedTables();
    return {
      sourceSchema: { recordedAt: now.toISOString(), tables },
      alerts: [],
    };
  } catch (err) {
    return {
      sourceSchema: null,
      alerts: [
        {
          check: "columns",
          message: `Could not read the source columns: ${errorMessage(err)}`,
        },
      ],
    };
  }
}

export function checkSlot(slot: SlotStatus | null): Alert[] {
  if (!slot) return [{ check: "slot", message: "Replication slot is missing" }];

  const alerts: Alert[] = [];
  if (!slot.walStatus || !HEALTHY_WAL_STATUSES.includes(slot.walStatus)) {
    alerts.push({
      check: "slot",
      message: `Replication slot wal_status is ${slot.walStatus}`,
    });
  }
  if ((slot.retainedWalBytes ?? 0) > MAX_RETAINED_WAL_BYTES) {
    alerts.push({
      check: "retained-wal",
      message: `Replication slot retains ${slot.retainedWalBytes} bytes of WAL, over 2 GB`,
    });
  }
  return alerts;
}

export function assertSlotUsable(
  slot: SlotStatus | null,
  state: CdcState,
): void {
  const missing = !slot && state.slotSeen;
  if (missing || slot?.walStatus === "lost") {
    throw new Error(
      `Replication slot is ${missing ? "missing" : "lost"}; follow "Full Re-snapshot" in docs/runbook/cdc.md, which includes moving the wrapper state file for this source aside`,
    );
  }
  if (state.slotSeen && !state.snapshotCompleted) {
    throw new Error(
      'The first snapshot did not complete, and repeating it can keep rows that were deleted in between; follow "Full Re-snapshot" in docs/runbook/cdc.md',
    );
  }
}

export function haltReason(state: CdcState): string | null {
  if (state.consecutiveFailures < MAX_CONSECUTIVE_FAILURES) return null;
  return (
    `Pipeline halted after ${state.consecutiveFailures} failed cycles in a row ` +
    `(last error: ${state.lastAttempt?.error ?? "the cycle died"}); ` +
    "fix the cause, then run pnpm cdc:resume"
  );
}

type LocalStatus = { state: CdcState; now: Date } & (
  | { mode: "drain"; cycleRunning: boolean }
  | { mode: "daemon"; debeziumFailure: string | null }
);

export function checkLocal(status: LocalStatus): Alert[] {
  if (status.mode === "daemon") {
    return status.debeziumFailure
      ? [{ check: "debezium", message: status.debeziumFailure }]
      : [];
  }
  const { state, now, cycleRunning } = status;
  const halted = haltReason(state);
  return [
    ...(halted ? [{ check: "halted" as const, message: halted }] : []),
    ...checkDrainAge(state, now),
    ...checkLastAttempt(state, cycleRunning),
    ...(state.lastAttempt?.alerts ?? []),
  ];
}

function checkDrainAge(state: CdcState, now: Date): Alert[] {
  const last = state.lastCompletedDrain;
  if (last && now.getTime() - Date.parse(last.endedAt) <= MAX_DRAIN_AGE_MS) {
    return [];
  }
  return [
    {
      check: "last-drain",
      message: last
        ? `Last completed drain ended ${last.endedAt}, over 30 hours ago`
        : "No drain has completed",
    },
  ];
}

function checkLastAttempt(state: CdcState, cycleRunning: boolean): Alert[] {
  const attempt = state.lastAttempt;
  if (!attempt || attempt.outcome === "completed") return [];
  if (attempt.outcome === "running") {
    return cycleRunning
      ? []
      : [
          {
            check: "cycle",
            message: `Cycle started ${attempt.startedAt} died before finishing`,
          },
        ];
  }
  const skippedSince =
    state.lastSkippedAt !== null &&
    Date.parse(state.lastSkippedAt) > Date.parse(attempt.startedAt);
  return skippedSince
    ? []
    : [
        {
          check: "cycle",
          message: `Cycle started ${attempt.startedAt} ${attempt.outcome}: ${attempt.error}`,
        },
      ];
}
