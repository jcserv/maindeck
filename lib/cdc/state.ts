import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { SnapshotMode } from "#cdc/debezium";
import { parseJson, readIfExists } from "#cdc/files";

const AlertSchema = z.object({
  check: z.enum([
    "retained-wal",
    "slot",
    "last-drain",
    "cycle",
    "halted",
    "debezium",
  ]),
  message: z.string(),
});

const FenceSchema = z.object({ id: z.string(), lsn: z.string() });

const StateSchema = z.object({
  lastFence: FenceSchema.nullable(),
  lastCompletedDrain: z
    .object({ startedAt: z.iso.datetime(), endedAt: z.iso.datetime() })
    .nullable(),
  lastAttempt: z
    .object({
      startedAt: z.iso.datetime(),
      endedAt: z.iso.datetime().nullable(),
      outcome: z.enum(["running", "completed", "failed", "capped"]),
      fence: FenceSchema.nullable(),
      error: z.string().nullable(),
      alerts: z.array(AlertSchema),
    })
    .nullable(),
  lastSkippedAt: z.iso.datetime().nullable(),
  slotSeen: z.boolean().default(false),
  snapshotCompleted: z.boolean().default(false),
  consecutiveFailures: z.number().int().min(0).default(0),
});

export type Alert = z.infer<typeof AlertSchema>;
export type Fence = z.infer<typeof FenceSchema>;
export type CdcState = z.infer<typeof StateSchema>;

export interface StateStore {
  read(): Promise<CdcState>;
  write(state: CdcState): Promise<void>;
}

export const emptyState: CdcState = {
  lastFence: null,
  lastCompletedDrain: null,
  lastAttempt: null,
  lastSkippedAt: null,
  slotSeen: false,
  snapshotCompleted: false,
  consecutiveFailures: 0,
};

export function snapshotModeFor(state: CdcState): SnapshotMode {
  return state.snapshotCompleted ? "no_data" : "initial";
}

export function createStateStore(file: string): StateStore {
  return {
    async read() {
      const raw = await readIfExists(file);
      if (raw === null) return emptyState;
      const parsed = StateSchema.safeParse(parseJson(file, raw));
      if (!parsed.success) {
        throw new Error(
          `${file} is not a valid CDC state file: ${z.prettifyError(parsed.error)}`,
        );
      }
      return parsed.data;
    },
    async write(state) {
      await fs.mkdir(path.dirname(file), { recursive: true });
      const temporary = `${file}.${process.pid}.tmp`;
      await fs.writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`);
      await fs.rename(temporary, file);
    },
  };
}
