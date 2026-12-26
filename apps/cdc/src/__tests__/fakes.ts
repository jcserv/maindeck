import type { DebeziumControl, SnapshotMode } from "#cdc/debezium";
import type { SlotStatus, SourceSession } from "#cdc/source";
import { emptyState, type CdcState, type StateStore } from "#cdc/state";

function lsn(value: number): string {
  return `0/${value.toString(16).toUpperCase()}`;
}

export class FakeWorld {
  time = new Date("2026-12-24T12:00:00Z").getTime();
  wal = 100;
  slot: SlotStatus | null = {
    confirmedFlushLsn: lsn(50),
    walStatus: "reserved",
    retainedWalBytes: 0,
  };
  running = false;
  engineFailure: string | null = null;
  snapshotMode: SnapshotMode | null = null;
  state: CdcState = emptyState;
  events: string[] = [];
  controller = new AbortController();
  onSleep: () => void = () => {};
  connectError: Error | null = null;
  startError: Error | null = null;
  stopError: Error | null = null;
  readPendingTables: SourceSession["readPendingTables"] = async () => [];
  readCapturedTables: SourceSession["readCapturedTables"] = async () => [
    {
      schema: "public",
      name: "card",
      hasRows: true,
      columns: [{ name: "id", transactionId: "700" }],
    },
  ];
  private fences = 0;

  readonly clock = {
    now: () => new Date(this.time),
    sleep: async (ms: number, signal: AbortSignal) => {
      this.time += ms;
      this.onSleep();
      signal.throwIfAborted();
    },
  };

  readonly debezium: DebeziumControl = {
    start: async (snapshotMode) => {
      this.events.push("start");
      this.snapshotMode = snapshotMode;
      this.running = true;
      if (this.startError) throw this.startError;
    },
    stop: async () => {
      this.events.push("stop");
      this.running = false;
      if (this.stopError) throw this.stopError;
    },
    isRunning: async () => this.running,
    findFailure: async () =>
      this.running ? this.engineFailure : "Debezium is not running",
  };

  readonly store: StateStore = {
    read: async () => this.state,
    write: async (state) => {
      this.state = state;
    },
  };

  readonly openSource = async (): Promise<SourceSession> => {
    if (this.connectError) throw this.connectError;
    this.events.push("open");
    return {
      writeFence: async () => {
        this.wal += 10;
        this.fences += 1;
        this.events.push("fence");
        return { id: String(this.fences), lsn: lsn(this.wal) };
      },
      readSlot: async () => this.slot,
      readPendingTables: () => this.readPendingTables(),
      readCapturedTables: () => this.readCapturedTables(),
      close: async () => {
        this.events.push("close");
      },
    };
  };

  confirm(position: number): void {
    this.slot = {
      confirmedFlushLsn: lsn(position),
      walStatus: "reserved",
      retainedWalBytes: 0,
    };
  }

  completedDrain(endedAt: string): void {
    this.state = {
      ...this.state,
      lastCompletedDrain: { startedAt: endedAt, endedAt },
      lastFence: { id: "0", lsn: lsn(40) },
      slotSeen: true,
      snapshotCompleted: true,
    };
  }
}
