import type { DebeziumControl } from "#cdc/debezium";
import { decideGate, type EndpointActivity } from "#cdc/gate";
import { parseLsn } from "#cdc/lsn";
import {
  assertSlotUsable,
  checkSlot,
  haltReason,
  readSourceSchema,
} from "#cdc/monitoring";
import { errorMessage, withCleanup, type Clock } from "#cdc/runtime";
import type { SourceSession } from "#cdc/source";
import {
  snapshotModeFor,
  type Alert,
  type CdcState,
  type Fence,
  type StateStore,
} from "#cdc/state";

const CAP_MS = 15 * 60 * 1000;
const FIRST_RUN_CAP_MS = 2 * 60 * 60 * 1000;
const POLL_MS = 2_000;
const TRAILING_ROW_INTERVAL_MS = 30_000;

interface CycleDeps {
  clock: Clock;
  debezium: DebeziumControl;
  store: StateStore;
  openSource(): Promise<SourceSession>;
  activity: EndpointActivity | null;
  signal: AbortSignal;
  log(message: string): void;
}

type CycleResult =
  | { kind: "skipped"; reason: string }
  | { kind: "drained"; fence: Fence; alerts: Alert[] };

type SaveState = (patch: Partial<CdcState>) => Promise<void>;

class CycleCapError extends Error {
  constructor(capMs: number) {
    super(`Cycle ran longer than ${capMs / 60_000} minutes and was stopped`);
  }
}

export async function runCycle(deps: CycleDeps): Promise<CycleResult> {
  const { clock, store } = deps;
  let state = await store.read();
  const save: SaveState = async (patch) => {
    state = { ...state, ...patch };
    await store.write(state);
  };

  const halted = haltReason(state);
  if (halted) throw new Error(halted);

  const startedAt = clock.now().toISOString();
  const attempt = {
    startedAt,
    endedAt: null,
    fence: null,
    error: null,
    alerts: [],
  };

  try {
    const last = state.lastCompletedDrain;
    const gate = await decideGate({
      now: clock.now(),
      lastDrainEndedAt: last && new Date(last.endedAt),
      pendingTables: state.pendingTables,
      activity: deps.activity,
    });
    if (!gate.run) {
      await save({ lastSkippedAt: clock.now().toISOString() });
      return { kind: "skipped", reason: gate.reason };
    }
    deps.log(`Draining: ${gate.reason}`);

    await save({ lastAttempt: { ...attempt, outcome: "running" } });
    const { fence, alerts, pendingTables, sourceSchema } = await drain(
      deps,
      state,
      startedAt,
      save,
    );
    const endedAt = clock.now().toISOString();
    await save({
      consecutiveFailures: 0,
      snapshotCompleted: true,
      lastFence: fence,
      pendingTables,
      sourceSchema,
      lastCompletedDrain: { startedAt, endedAt },
      lastAttempt: { ...attempt, endedAt, outcome: "completed", fence, alerts },
    });
    return { kind: "drained", fence, alerts };
  } catch (err) {
    await save({
      lastAttempt: {
        ...attempt,
        endedAt: clock.now().toISOString(),
        outcome: err instanceof CycleCapError ? "capped" : "failed",
        error: errorMessage(err),
      },
    });
    throw err;
  }
}

async function drain(
  deps: CycleDeps,
  state: CdcState,
  startedAt: string,
  save: SaveState,
): Promise<
  { fence: Fence; alerts: Alert[] } & Pick<
    CdcState,
    "pendingTables" | "sourceSchema"
  >
> {
  const { clock, debezium, log } = deps;
  const capMs = state.lastCompletedDrain ? CAP_MS : FIRST_RUN_CAP_MS;
  const deadline = Date.parse(startedAt) + capMs;
  const source = await deps.openSource();

  return withCleanup(async () => {
    // Connecting wakes a billed compute, so failures count from here on. Counted
    // before the work starts, so a cycle that is killed also counts.
    await save({ consecutiveFailures: state.consecutiveFailures + 1 });
    const slot = await source.readSlot();
    assertSlotUsable(slot, state);
    // Read before the fence, so everything it lists is drained with the fence.
    const schema = await readSourceSchema(source, clock.now());
    const earlyFence = slot ? await fenceOnSlot() : null;

    const fence = await withCleanup(async () => {
      await debezium.start(snapshotModeFor(state));
      const target = earlyFence ?? (await fenceAfterSlotExists());
      log(`Waiting for ${target.lsn}`);
      await waitUntilConfirmed(target);
      return target;
    }, debezium.stop);

    const pendingTables = await readPendingTables();
    return {
      fence,
      alerts: [...checkSlot(await source.readSlot()), ...schema.alerts],
      pendingTables,
      sourceSchema: schema.sourceSchema,
    };
  }, source.close);

  async function readPendingTables(): Promise<string[]> {
    while (true) {
      const tables = await source.readPendingTables();
      if (tables) return tables;
      if (clock.now().getTime() >= deadline) throw new CycleCapError(capMs);
      await clock.sleep(POLL_MS, deps.signal);
    }
  }

  // A new slot starts past any earlier fence, which would end the drain mid-snapshot.
  async function fenceAfterSlotExists(): Promise<Fence> {
    await pollUntil(async () =>
      Boolean((await source.readSlot())?.confirmedFlushLsn),
    );
    return fenceOnSlot();
  }

  async function fenceOnSlot(): Promise<Fence> {
    await save({ slotSeen: true });
    return source.writeFence();
  }

  // Debezium confirms the commit before the last row it received, so on an idle
  // source the fence is only confirmed once a later row follows it.
  async function waitUntilConfirmed(fence: Fence): Promise<void> {
    const target = parseLsn(fence.lsn);
    let nextTrailingRowAt = 0;
    await pollUntil(async () => {
      const confirmed = (await source.readSlot())?.confirmedFlushLsn;
      if (confirmed && parseLsn(confirmed) >= target) return true;
      if (clock.now().getTime() >= nextTrailingRowAt) {
        await source.writeFence();
        nextTrailingRowAt = clock.now().getTime() + TRAILING_ROW_INTERVAL_MS;
      }
      return false;
    });
  }

  async function pollUntil(done: () => Promise<boolean>): Promise<void> {
    while (!(await done())) {
      deps.signal.throwIfAborted();
      const failure = await debezium.findFailure();
      if (failure) throw new Error(failure);
      if (clock.now().getTime() >= deadline) throw new CycleCapError(capMs);
      await clock.sleep(POLL_MS, deps.signal);
    }
  }
}
