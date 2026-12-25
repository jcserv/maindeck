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

  it("surfaces read errors other than a missing file", async () => {
    await fs.mkdir(file, { recursive: true });
    await expect(createStateStore(file).read()).rejects.toThrow(/EISDIR/);
  });
});
