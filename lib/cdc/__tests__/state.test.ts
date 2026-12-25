import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createStateStore, emptyState } from "#cdc/state";

describe("createStateStore", () => {
  let dir: string;
  let file: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "cdc-state-"));
    file = path.join(dir, "nested", "state.json");
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("starts empty, then round-trips and leaves no temporary file", async () => {
    const store = createStateStore(file);
    expect(await store.read()).toEqual(emptyState);
    const next = { ...emptyState, lastFence: { id: "7", lsn: "0/10" } };
    await store.write(next);
    expect(await store.read()).toEqual(next);
    expect(await fs.readdir(path.dirname(file))).toEqual(["state.json"]);
  });

  it.each(["{", '{"lastFence": 3}'])(
    "refuses a damaged file instead of treating it as a first run: %s",
    async (content) => {
      await fs.mkdir(path.dirname(file));
      await fs.writeFile(file, content);
      await expect(createStateStore(file).read()).rejects.toThrow(file);
    },
  );

  it("reads a file written before the failure count and slot flags existed", async () => {
    const { lastFence, lastCompletedDrain, lastAttempt, lastSkippedAt } =
      emptyState;
    await fs.mkdir(path.dirname(file));
    await fs.writeFile(
      file,
      JSON.stringify({
        lastFence,
        lastCompletedDrain,
        lastAttempt,
        lastSkippedAt,
      }),
    );
    expect(await createStateStore(file).read()).toEqual(emptyState);
  });

  it("refuses a Neon state file that belongs to another project or endpoint", async () => {
    const production = { projectId: "project-1", endpointId: "ep-1" };
    const store = createStateStore(file, production);
    await store.write(await store.read());

    expect((await store.read()).neon).toEqual(production);
    for (const other of [
      { ...production, projectId: "project-2" },
      { ...production, endpointId: "ep-2" },
    ]) {
      await expect(createStateStore(file, other).read()).rejects.toThrow(
        /project-1.*ep-1.*CDC_INSTANCE/,
      );
    }
  });

  it("surfaces read errors other than a missing file", async () => {
    await fs.mkdir(file, { recursive: true });
    await expect(createStateStore(file).read()).rejects.toThrow(/EISDIR/);
  });
});
