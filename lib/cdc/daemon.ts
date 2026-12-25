import type { DebeziumControl } from "#cdc/debezium";
import { parseLsn } from "#cdc/lsn";
import { assertSlotUsable, checkSlot, readSourceSchema } from "#cdc/monitoring";
import { withCleanup, type Clock } from "#cdc/runtime";
import type { SourceSession } from "#cdc/source";
import {
  snapshotModeFor,
  type Alert,
  type CdcState,
  type Fence,
  type StateStore,
} from "#cdc/state";

const FENCE_INTERVAL_MS = 5 * 60 * 1000;
const POLL_MS = 10_000;

interface DaemonDeps {
  clock: Clock;
  debezium: DebeziumControl;
  store: StateStore;
  openSource(): Promise<SourceSession>;
  signal: AbortSignal;
  onAlert(alert: Alert): void;
}

export async function runDaemon(deps: DaemonDeps): Promise<void> {
  const { clock, debezium, signal, store } = deps;
  const startedAt = clock.now().getTime();
  let state = await store.read();
  let snapshotFence: Fence | null = null;
  await withSource(deps, async (source) =>
    assertSlotUsable(await source.readSlot(), state),
  );

  await withCleanup(async () => {
    await debezium.start(snapshotModeFor(state));
    await streamUntilSignal().catch((err: unknown) => {
      if (!signal.aborted) throw err;
    });
  }, debezium.stop);

  async function streamUntilSignal(): Promise<void> {
    let nextFenceAt = startedAt;
    while (!signal.aborted) {
      const failure = await debezium.findFailure();
      if (failure) {
        deps.onAlert({ check: "debezium", message: failure });
        throw new Error(failure);
      }
      if (clock.now().getTime() >= nextFenceAt) {
        await withSource(deps, fenceAndCheck);
        nextFenceAt =
          clock.now().getTime() + (awaitingFirstSlot() ? 0 : FENCE_INTERVAL_MS);
      }
      await clock.sleep(POLL_MS, signal);
    }
  }

  function awaitingFirstSlot(): boolean {
    return (
      !state.slotSeen && clock.now().getTime() - startedAt < FENCE_INTERVAL_MS
    );
  }

  async function save(patch: Partial<CdcState>): Promise<void> {
    state = { ...state, ...patch };
    await store.write(state);
  }

  async function fenceAndCheck(source: SourceSession): Promise<void> {
    const slot = await source.readSlot();
    const confirmed = slot?.confirmedFlushLsn;
    if (confirmed) {
      if (!state.slotSeen) await save({ slotSeen: true });
      const lastFence = await source.writeFence();
      // Like a first drain, the snapshot is done once a fence written after the
      // slot existed is confirmed.
      snapshotFence ??= lastFence;
      const snapshotCompleted =
        state.snapshotCompleted ||
        parseLsn(confirmed) >= parseLsn(snapshotFence.lsn);
      await save({ lastFence, snapshotCompleted });
    }
    if (state.snapshotCompleted) {
      const { sourceSchema, alerts } = await readSourceSchema(
        source,
        clock.now(),
      );
      await save({ sourceSchema });
      alerts.forEach(deps.onAlert);
    }
    if (!awaitingFirstSlot()) checkSlot(slot).forEach(deps.onAlert);
  }
}

async function withSource(
  deps: DaemonDeps,
  use: (source: SourceSession) => Promise<void>,
): Promise<void> {
  const source = await deps.openSource();
  await withCleanup(() => use(source), source.close);
}
