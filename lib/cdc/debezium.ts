import type { Alert } from "#cdc/state";

export type SnapshotMode = "initial" | "no_data";

export interface DebeziumControl {
  start(snapshotMode: SnapshotMode): Promise<void>;
  stop(): Promise<void>;
  isRunning(): Promise<boolean>;
}

export type RunCommand = (
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
) => Promise<string>;

export function createDebeziumControl({
  composeFile,
  env,
  run,
}: {
  composeFile: string;
  env: (snapshotMode?: SnapshotMode) => NodeJS.ProcessEnv;
  run: RunCommand;
}): DebeziumControl {
  const compose = (args: string[], snapshotMode?: SnapshotMode) =>
    run("docker", ["compose", "-f", composeFile, ...args], env(snapshotMode));
  return {
    async start(snapshotMode) {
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
  };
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
