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
    "fence",
    "columns",
    "r2-usage",
  ]),
  message: z.string(),
});

const FenceSchema = z.object({ id: z.string(), lsn: z.string() });

const NeonBindingSchema = z.object({
  projectId: z.string(),
  endpointId: z.string(),
});

const CapturedTableSchema = z.object({
  schema: z.string(),
  name: z.string(),
  hasRows: z.boolean(),
  columns: z.array(z.object({ name: z.string(), transactionId: z.string() })),
});

const SourceSchemaSchema = z.object({
  recordedAt: z.iso.datetime(),
  tables: z.array(CapturedTableSchema),
});

const StateSchema = z.object({
  neon: NeonBindingSchema.nullable().default(null),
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
  pendingTables: z.array(z.string()).default([]),
  sourceSchema: SourceSchemaSchema.nullable().default(null),
  slotSeen: z.boolean().default(false),
  snapshotCompleted: z.boolean().default(false),
  consecutiveFailures: z.number().int().min(0).default(0),
});

export type Alert = z.infer<typeof AlertSchema>;
export type Fence = z.infer<typeof FenceSchema>;
export type CapturedTable = z.infer<typeof CapturedTableSchema>;
export type SourceSchema = z.infer<typeof SourceSchemaSchema>;
type NeonBinding = z.infer<typeof NeonBindingSchema>;
export type CdcState = z.infer<typeof StateSchema>;

export interface StateStore {
  read(): Promise<CdcState>;
  write(state: CdcState): Promise<void>;
}

export const emptyState: CdcState = {
  neon: null,
  lastFence: null,
  lastCompletedDrain: null,
  lastAttempt: null,
  lastSkippedAt: null,
  pendingTables: [],
  sourceSchema: null,
  slotSeen: false,
  snapshotCompleted: false,
  consecutiveFailures: 0,
};

export function snapshotModeFor(state: CdcState): SnapshotMode {
  return state.snapshotCompleted ? "no_data" : "initial";
}

function bindToNeon(
  file: string,
  state: CdcState,
  { projectId, endpointId }: NeonBinding,
): CdcState {
  const bound = state.neon;
  if (
    bound &&
    (bound.projectId !== projectId || bound.endpointId !== endpointId)
  ) {
    throw new Error(
      `${file} belongs to Neon project ${bound.projectId}, endpoint ${bound.endpointId}, ` +
        `but the configuration names project ${projectId}, endpoint ${endpointId}. ` +
        "For a different database, set CDC_INSTANCE to a new name. " +
        "For the same database behind a new endpoint, update neon in the state file",
    );
  }
  return { ...state, neon: { projectId, endpointId } };
}

export function createStateStore(
  file: string,
  neon: NeonBinding | null = null,
): StateStore {
  const bind = (state: CdcState) =>
    neon ? bindToNeon(file, state, neon) : state;
  return {
    async read() {
      const raw = await readIfExists(file);
      if (raw === null) return bind(emptyState);
      const parsed = StateSchema.safeParse(parseJson(file, raw));
      if (!parsed.success) {
        throw new Error(
          `${file} is not a valid CDC state file: ${z.prettifyError(parsed.error)}`,
        );
      }
      return bind(parsed.data);
    },
    async write(state) {
      await fs.mkdir(path.dirname(file), { recursive: true });
      const temporary = `${file}.${process.pid}.tmp`;
      await fs.writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`);
      await fs.rename(temporary, file);
    },
  };
}
