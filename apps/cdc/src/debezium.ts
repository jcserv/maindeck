import type { Clock } from "#cdc/runtime";
import type { Alert } from "#cdc/state";

export type SnapshotMode = "initial" | "no_data";

export interface DebeziumControl {
  start(snapshotMode: SnapshotMode): Promise<void>;
  stop(): Promise<void>;
  isRunning(): Promise<boolean>;
  findFailure(): Promise<string | null>;
}

export type RunCommand = (
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
) => Promise<string>;

export function createDebeziumControl({
  composeFile,
  env,
  clock,
  run,
}: {
  composeFile: string;
  env: (snapshotMode?: SnapshotMode) => NodeJS.ProcessEnv;
  clock: Pick<Clock, "now">;
  run: RunCommand;
}): DebeziumControl {
  const compose = (args: string[], snapshotMode?: SnapshotMode) =>
    run("docker", ["compose", "-f", composeFile, ...args], env(snapshotMode));
  let startedAt: string | null = null;

  async function readLastError(): Promise<string | null> {
    const since = startedAt ? ["--since", startedAt] : [];
    try {
      return lastError(
        await compose([
          "--profile",
          "debezium",
          "logs",
          "--no-color",
          "--no-log-prefix",
          "--tail",
          "2000",
          ...since,
          "debezium",
        ]),
      );
    } catch {
      return null;
    }
  }

  return {
    async start(snapshotMode) {
      startedAt = clock.now().toISOString();
      await compose(["up", "-d", "debezium"], snapshotMode);
    },
    async stop() {
      await compose(["stop", "debezium"]);
    },
    async isRunning() {
      const services = await compose([
        "--profile",
        "debezium",
        "ps",
        "--status",
        "running",
        "--services",
      ]);
      return services.split("\n").includes("debezium");
    },
    // The container outlives a stopped engine, so its health check decides.
    async findFailure() {
      const [state, health] = (
        await compose([
          "--profile",
          "debezium",
          "ps",
          "--format",
          "{{.State}} {{.Health}}",
          "debezium",
        ])
      )
        .trim()
        .split(" ");
      if (state === "running" && health !== "unhealthy") return null;
      const failure =
        state === "running"
          ? "Debezium stopped streaming"
          : "Debezium is not running";
      const error = await readLastError();
      return error ? `${failure}: ${error}` : failure;
    },
  };
}

function lastError(logs: string): string | null {
  const lines = logs.split("\n").filter((line) => line.trim());
  const engineFailedAt = lines.findLastIndex((line) =>
    line.includes("Engine has failed with"),
  );
  const errorAt =
    engineFailedAt === -1
      ? lines.findLastIndex((line) => / ERROR /.test(line))
      : engineFailedAt;
  if (errorAt === -1) return lines.at(-1) ?? null;
  const error = lines[errorAt]!.replace(/^.*? ERROR +\[[^\]]*\] \([^)]*\) /, "");
  const following = lines.slice(errorAt + 1);
  const nextEntryAt = following.findIndex((line) => /^\d{4}-\d\d-\d\d /.test(line));
  const stackTrace =
    nextEntryAt === -1 ? following : following.slice(0, nextEntryAt);
  const cause = stackTrace.findLast((line) => line.startsWith("Caused by: "));
  return cause ? `${error}; ${cause}` : error;
}

// Call only while holding the lock: then any running Debezium has no live owner.
export async function stopOrphan(
  debezium: DebeziumControl,
  onAlert: (alert: Alert) => void,
): Promise<boolean> {
  if (!(await debezium.isRunning())) return false;
  onAlert({
    check: "debezium",
    message: "Debezium was running without a wrapper; stopping it",
  });
  await debezium.stop();
  return true;
}

export function parseExcludedColumns(applicationProperties: string): RegExp[] {
  const list = /^debezium\.source\.column\.exclude\.list=(.*)$/m.exec(
    applicationProperties,
  )?.[1];
  return (list ?? "")
    .split(",")
    .map((pattern) => pattern.trim())
    .filter(Boolean)
    .map((pattern) => new RegExp(`^(?:${pattern})$`, "i"));
}
