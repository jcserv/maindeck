import { describe, expect, it } from "vitest";
import { createDebeziumControl, stopOrphan } from "#cdc/debezium";
import type { Alert } from "#cdc/state";
import { FakeWorld } from "./fakes";

describe("createDebeziumControl", () => {
  it("is running only when the debezium service itself is listed", async () => {
    let output = "";
    const control = createDebeziumControl({
      composeFile: "/repo/cdc/docker-compose.yml",
      env: () => process.env,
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
      composeFile: "/repo/cdc/docker-compose.yml",
      env: () => process.env,
      run: async (command, args) => {
        commands.push([command, ...args].join(" "));
        return "";
      },
    });
    await control.start("no_data");
    await control.stop();
    expect(commands).toEqual([
      "docker compose -f /repo/cdc/docker-compose.yml up -d debezium",
      "docker compose -f /repo/cdc/docker-compose.yml stop debezium",
    ]);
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
