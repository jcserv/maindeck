import type {
  R2BucketSettings,
  R2Usage,
  R2UsageWindow,
} from "@maindeck/adapter-r2/usage";
import type {
  Configured,
  MonitoringConfig,
} from "#cdc/monitoring-config";
import { errorMessage } from "#cdc/runtime";
import type { Alert, CapturedTable, CdcState } from "#cdc/state";
import type { Warehouse } from "#cdc/warehouse";

const MAX_DAEMON_FENCE_AGE_MS = 15 * 60 * 1000;
const USAGE_WINDOW_DAYS = 30;
const FENCE = "fence freshness";
const COLUMNS = "source columns in Iceberg";
const R2 = "R2 storage and Class A operations";

interface CheckReport {
  notes: string[];
  alerts: Alert[];
}

export interface NamedWarehouse {
  name: string;
  warehouse: Configured<Warehouse>;
}

interface ExternalChecks {
  mode: "daemon" | "drain";
  state: CdcState;
  now: Date;
  warehouses: NamedWarehouse[];
  excludedColumns: RegExp[];
  r2: MonitoringConfig["r2"];
  readR2Usage(
    settings: R2BucketSettings,
    window: R2UsageWindow,
  ): Promise<R2Usage>;
}

export async function runExternalChecks(
  checks: ExternalChecks,
): Promise<CheckReport> {
  const reports = await Promise.all([
    ...checks.warehouses.flatMap((warehouse) => [
      checkWarehouse("fence", FENCE, warehouse, checks, checkFence),
      checkWarehouse("columns", COLUMNS, warehouse, checks, checkColumns),
    ]),
    checkR2(checks),
  ]);
  return {
    notes: reports.flatMap((report) => report.notes),
    alerts: reports.flatMap((report) => report.alerts),
  };
}

async function checkWarehouse(
  check: Alert["check"],
  subject: string,
  { name, warehouse }: NamedWarehouse,
  checks: ExternalChecks,
  run: (
    name: string,
    label: string,
    warehouse: Warehouse,
    checks: ExternalChecks,
  ) => Promise<CheckReport>,
): Promise<CheckReport> {
  const label = `${subject}, read by ${name}`;
  if (!warehouse.configured) return notRun(label, warehouse.reason);
  return guarded(check, label, () =>
    run(name, label, warehouse.settings, checks),
  );
}

function notRun(label: string, reason: string): CheckReport {
  return { notes: [`Not run: ${label}: ${reason}`], alerts: [] };
}

async function guarded(
  check: Alert["check"],
  label: string,
  body: () => Promise<CheckReport>,
): Promise<CheckReport> {
  try {
    return await body();
  } catch (err) {
    return {
      notes: [],
      alerts: [
        { check, message: `Could not check ${label}: ${errorMessage(err)}` },
      ],
    };
  }
}

function minutes(ms: number): string {
  return `${Math.round(ms / 60_000)} minutes`;
}

async function checkFence(
  name: string,
  label: string,
  warehouse: Warehouse,
  { mode, state, now }: ExternalChecks,
): Promise<CheckReport> {
  const expected = state.lastFence;
  if (!expected) return notRun(label, "the wrapper has recorded no fence yet");

  const newest = await warehouse.newestFence();
  const recorded = mode === "drain" ? "drained" : "written";
  const behind = (message: string): CheckReport => ({
    notes: [],
    alerts: [{ check: "fence", message }],
  });
  if (!newest) {
    return behind(
      `${name} has no fence at all; the last fence ${recorded} is ${expected.id}`,
    );
  }

  const found = `newest fence ${newest.id}, created ${newest.createdAt.toISOString()}`;
  const missingIds = Math.max(
    0,
    Number(BigInt(expected.id) - BigInt(newest.id)),
  );
  const idGap = `${missingIds} ids behind fence ${expected.id}, the last one ${recorded}`;
  const ageMs = now.getTime() - newest.createdAt.getTime();
  const stale =
    mode === "drain" ? missingIds > 0 : ageMs > MAX_DAEMON_FENCE_AGE_MS;
  if (!stale) return { notes: [`OK: ${label}: ${found}, ${idGap}`], alerts: [] };

  const drainEndedAt = state.lastCompletedDrain?.endedAt;
  const timeGap =
    mode === "drain" && drainEndedAt
      ? `${minutes(Date.parse(drainEndedAt) - newest.createdAt.getTime())} older than the end of the last drain at ${drainEndedAt}`
      : `${minutes(ageMs)} old`;
  return behind(`${name} is behind: ${found}, is ${idGap}, and ${timeGap}`);
}

async function checkColumns(
  name: string,
  label: string,
  warehouse: Warehouse,
  { state, excludedColumns }: ExternalChecks,
): Promise<CheckReport> {
  const schema = state.sourceSchema;
  if (!schema) {
    return notRun(
      label,
      "no source columns are recorded yet; the next completed cycle, or the daemon, records them",
    );
  }

  const changeLogs = await warehouse.listColumns();
  const reports = await Promise.all(
    schema.tables.map((table) =>
      checkTable(name, warehouse, changeLogs, table, excludedColumns),
    ),
  );
  const notes = reports.flatMap((report) => report.notes);
  const alerts = reports.flatMap((report) => report.alerts);
  const clean = reports.filter(
    (report) => report.notes.length + report.alerts.length === 0,
  ).length;
  const summary = `${label}: ${clean} of ${schema.tables.length} captured tables have every source column recorded at ${schema.recordedAt}`;
  return {
    notes: [`${alerts.length === 0 ? "OK" : "Checked"}: ${summary}`, ...notes],
    alerts,
  };
}

async function checkTable(
  name: string,
  warehouse: Warehouse,
  changeLogs: Map<string, Set<string>>,
  table: CapturedTable,
  excludedColumns: RegExp[],
): Promise<CheckReport> {
  const source = `${table.schema}.${table.name}`;
  const changeLog = `${table.schema}_${table.name}`;
  const columns = changeLogs.get(changeLog);
  const alert = (message: string): CheckReport => ({
    notes: [],
    alerts: [{ check: "columns", message }],
  });
  if (!columns) {
    return table.hasRows
      ? alert(
          `${name} has no change log for ${source}, although Postgres reports rows in it`,
        )
      : {
          notes: [
            `Pending: ${name} has no change log for ${source}; Postgres reports no rows in it`,
          ],
          alerts: [],
        };
  }

  const missing = table.columns.filter(
    (column) =>
      !columns.has(column.name) &&
      !excludedColumns.some((pattern) =>
        pattern.test(`${source}.${column.name}`),
      ),
  );
  if (missing.length === 0) return { notes: [], alerts: [] };

  const newest = await warehouse.newestTransactionId(changeLog);
  const list = (late: boolean) =>
    missing
      .filter(
        (column) =>
          late ===
          (newest !== null && BigInt(newest) > BigInt(column.transactionId)),
      )
      .map((column) => column.name)
      .join(", ");
  const [lost, pending] = [list(true), list(false)];
  return {
    alerts: lost
      ? alert(
          `${name} is missing ${source} columns ${lost}, although rows written after they were added have arrived`,
        ).alerts
      : [],
    notes: pending
      ? [
          `Pending: ${name} does not have ${source} columns ${pending}; no row written after they were last altered has arrived, so propagation is unproven`,
        ]
      : [],
  };
}

async function checkR2({
  r2,
  now,
  readR2Usage,
}: ExternalChecks): Promise<CheckReport> {
  if (!r2) {
    return {
      notes: [`Not applicable: ${R2}: CDC_CATALOG is local`],
      alerts: [],
    };
  }
  if (!r2.configured) return notRun(R2, r2.reason);
  const { settings } = r2;
  return guarded("r2-usage", R2, async () => {
    const usage = await readR2Usage(settings, {
      start: new Date(now.getTime() - USAGE_WINDOW_DAYS * 86_400_000),
      end: now,
    });
    const alerts: string[] = [];
    if (usage.storageBytes > settings.maxStorageBytes) {
      alerts.push(
        `R2 bucket ${settings.bucket} stores ${usage.storageBytes} bytes, over the limit of ${settings.maxStorageBytes}`,
      );
    }
    if (usage.classAOperations > settings.maxClassAOperations) {
      alerts.push(
        `R2 bucket ${settings.bucket} used ${usage.classAOperations} Class A operations in ${USAGE_WINDOW_DAYS} days, over the limit of ${settings.maxClassAOperations}`,
      );
    }
    if (usage.unclassifiedActions.length > 0) {
      alerts.push(
        `R2 reported operations with no known billing class, counted as Class A: ${usage.unclassifiedActions.join(", ")}`,
      );
    }
    return {
      notes: [
        `${alerts.length === 0 ? "OK" : "Checked"}: ${R2}: bucket ${settings.bucket} stores ${usage.storageBytes} bytes as of ${usage.storageSampledAt}, and used ${usage.classAOperations} Class A operations in ${USAGE_WINDOW_DAYS} days`,
      ],
      alerts: alerts.map((message) => ({ check: "r2-usage", message })),
    };
  });
}
