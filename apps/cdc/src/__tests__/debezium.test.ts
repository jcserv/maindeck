import { describe, expect, it } from "vitest";
import {
  createDebeziumControl,
  parseExcludedColumns,
  stopOrphan,
} from "#cdc/debezium";
import type { Alert } from "#cdc/state";
import { FakeWorld } from "./fakes";

describe("createDebeziumControl", () => {
  it("is running only when the debezium service itself is listed", async () => {
    let output = "";
    const control = createDebeziumControl({
      composeFile: "/repo/apps/cdc/docker-compose.yml",
      env: () => process.env,
      clock: new FakeWorld().clock,
      run: async () => output,
    });
    output = "postgres\ndebezium\n";
    expect(await control.isRunning()).toBe(true);
    output = "postgres\ndebezium-ui\n";
    expect(await control.isRunning()).toBe(false);
  });

  it("issues the compose commands that start and stop only Debezium", async () => {
    const commands: string[] = [];
    const control = createDebeziumControl({
      composeFile: "/repo/apps/cdc/docker-compose.yml",
      env: () => process.env,
      clock: new FakeWorld().clock,
      run: async (command, args) => {
        commands.push([command, ...args].join(" "));
        return "";
      },
    });
    await control.start("no_data");
    await control.stop();
    expect(commands).toEqual([
      "docker compose -f /repo/apps/cdc/docker-compose.yml up -d debezium",
      "docker compose -f /repo/apps/cdc/docker-compose.yml stop debezium",
    ]);
  });
});

describe("findFailure", () => {
  const engineError = [
    "2026-12-25 07:56:50,100 ERROR [an.earlier.Problem] (main) Retrying",
    "Caused by: java.io.IOException: an earlier cause",
    "2026-12-25 07:56:57,215 ERROR [io.debezium.Engine] (main) Engine has failed with : BatchException",
    "\tat io.debezium.Engine.run(Engine.java:1)",
    "Caused by: io.debezium.DebeziumException: Error while executing batch",
    "\t... 1 more",
    "Caused by: java.lang.IllegalArgumentException: Cannot change column type: value: string -> int",
    "2026-12-25 07:56:57,498 INFO  [io.debezium.Engine] (main) Engine state has changed from 'STOPPING' to 'STOPPED'",
    "",
  ].join("\n");

  const controlSeeing = (container: string, readLogs: () => string) => {
    const logCommands: string[][] = [];
    const control = createDebeziumControl({
      composeFile: "/repo/apps/cdc/docker-compose.yml",
      env: () => process.env,
      clock: new FakeWorld().clock,
      run: async (_command, args) => {
        if (args.includes("ps")) return container;
        if (!args.includes("logs")) return "";
        logCommands.push(args);
        return readLogs();
      },
    });
    return { control, logCommands };
  };

  it.each(["running starting\n", "running healthy\n"])(
    "accepts %j without reading the logs",
    async (container) => {
      const { control, logCommands } = controlSeeing(container, () => engineError);
      expect(await control.findFailure()).toBeNull();
      expect(logCommands).toEqual([]);
    },
  );

  it("names the last error and its root cause when the engine stopped inside a running container", async () => {
    const { control } = controlSeeing("running unhealthy\n", () => engineError);
    expect(await control.findFailure()).toBe(
      "Debezium stopped streaming: Engine has failed with : BatchException; " +
        "Caused by: java.lang.IllegalArgumentException: Cannot change column type: value: string -> int",
    );
  });

  it("keeps the root cause when its line is the last one in the logs", async () => {
    const { control } = controlSeeing("running unhealthy\n", () =>
      [
        "2026-12-25 07:56:57,215 ERROR [io.debezium.Engine] (main) Engine has failed with : BatchException",
        "\tat io.debezium.Engine.run(Engine.java:1)",
        "Caused by: java.lang.IllegalArgumentException: value: string -> int",
      ].join("\n"),
    );
    expect(await control.findFailure()).toBe(
      "Debezium stopped streaming: Engine has failed with : BatchException; " +
        "Caused by: java.lang.IllegalArgumentException: value: string -> int",
    );
  });

  it("names the engine failure, not the errors that its shutdown causes", async () => {
    const { control } = controlSeeing("running unhealthy\n", () =>
      [
        "2026-12-25 08:23:21,120 ERROR [io.debezium.Engine] (main) Engine has failed with : java.lang.InterruptedException: Time out while waiting for source task to start.",
        "\tat io.debezium.Engine.run(Engine.java:1)",
        "2026-12-25 08:24:00,213 ERROR [io.debezium.Snapshot] (main) Error during snapshot: interrupted",
        "Caused by: java.lang.InterruptedException: a later cause",
      ].join("\n"),
    );
    expect(await control.findFailure()).toBe(
      "Debezium stopped streaming: Engine has failed with : java.lang.InterruptedException: Time out while waiting for source task to start.",
    );
  });

  it("reads only the logs of the run it started, because the container keeps older ones", async () => {
    const { control, logCommands } = controlSeeing(
      "",
      () => "CDC_CATALOG_TOKEN: is required when CDC_CATALOG is basin\n",
    );
    await control.start("no_data");
    expect(await control.findFailure()).toBe(
      "Debezium is not running: CDC_CATALOG_TOKEN: is required when CDC_CATALOG is basin",
    );
    expect(logCommands[0]?.join(" ")).toContain(
      "--since 2026-12-24T12:00:00.000Z",
    );
  });

  it("still reports the failure when the logs are empty or unreadable", async () => {
    const readings = [
      () => "",
      () => {
        throw new Error("docker is down");
      },
    ];
    for (const readLogs of readings) {
      const { control } = controlSeeing("running unhealthy\n", readLogs);
      expect(await control.findFailure()).toBe("Debezium stopped streaming");
    }
  });
});

describe("stopOrphan", () => {
  it("alerts before stopping, so a failed stop is still reported", async () => {
    const world = new FakeWorld();
    const alerts: Alert[] = [];
    const stop = () => stopOrphan(world.debezium, (alert) => alerts.push(alert));

    expect(await stop()).toBe(false);
    expect(world.events).toEqual([]);

    world.running = true;
    world.stopError = new Error("docker is down");
    await expect(stop()).rejects.toThrow("docker is down");
    expect(alerts.map((alert) => alert.check)).toEqual(["debezium"]);

    world.running = true;
    world.stopError = null;
    expect(await stop()).toBe(true);
    expect(world.running).toBe(false);
  });
});

describe("parseExcludedColumns", () => {
  const excludes = (list: string, column: string) =>
    parseExcludedColumns(
      `debezium.source.slot.name=x\n${list}\ndebezium.format.key=connect\n`,
    ).some((pattern) => pattern.test(column));

  it("matches whole names as Debezium does", () => {
    const list =
      "debezium.source.column.exclude.list=public.card.search_tsv, public[.]deck[.](a|b)";
    expect(excludes(list, "public.card.search_tsv")).toBe(true);
    expect(excludes(list, "public.card.search_tsv_new")).toBe(false);
    expect(excludes(list, "public.deck.b")).toBe(true);
  });

  it("excludes nothing without the property", () => {
    expect(excludes("", "public.card.search_tsv")).toBe(false);
  });
});
