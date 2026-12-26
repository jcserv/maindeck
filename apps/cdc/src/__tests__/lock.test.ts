import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { acquireLock, readLockHolder } from "#cdc/lock";

describe("lock", () => {
  let dir: string;
  let file: string;
  let processes: Map<number, string>;
  const identify = async (pid: number) => processes.get(pid) ?? null;
  const acquire = (pid: number) =>
    acquireLock({ file, pid, label: "neon drain", identify });

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "cdc-lock-"));
    file = path.join(dir, "nested", "cdc.lock");
    processes = new Map([
      [100, "started-a"],
      [200, "started-b"],
    ]);
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("refuses a second holder until the first releases", async () => {
    const first = await acquire(100);
    expect(first).toMatchObject({ acquired: true });
    expect(await acquire(200)).toMatchObject({
      acquired: false,
      holder: { pid: 100, label: "neon drain" },
    });
    if (first.acquired) await first.release();
    expect(await acquire(200)).toMatchObject({ acquired: true });
    expect(await fs.readdir(path.dirname(file))).toHaveLength(1);
  });

  it("ignores the state files that share its directory", async () => {
    await fs.mkdir(path.dirname(file));
    await fs.writeFile(path.join(path.dirname(file), "state-neon.json"), "{}");
    expect(await acquire(100)).toMatchObject({ acquired: true });
  });

  it("reports no holder when no lock file exists", async () => {
    expect(await readLockHolder(file, identify)).toBeNull();
  });

  it("takes over a lock whose process died", async () => {
    await acquire(100);
    processes.delete(100);
    expect(await readLockHolder(file, identify)).toBeNull();
    expect(await acquire(200)).toMatchObject({ acquired: true });
  });

  it("takes over a lock whose pid now belongs to a different process", async () => {
    await acquire(100);
    processes.set(100, "started-later");
    expect(await acquire(200)).toMatchObject({ acquired: true });
  });

  it("fails on a damaged lock file and on an unidentifiable own process", async () => {
    await expect(acquire(300)).rejects.toThrow(/300/);
    await fs.mkdir(path.dirname(file), { recursive: true });
    for (const content of ["junk", '{"pid":"100"}']) {
      await fs.writeFile(file, content);
      await expect(acquire(100)).rejects.toThrow(file);
    }
  });

  it("lets only one of two processes take over the same dead lock", async () => {
    await acquire(100);
    processes.delete(100);
    processes.set(300, "started-c");

    const firstDone = Promise.withResolvers<void>();
    const sawDeadHolder = Promise.withResolvers<void>();
    const slow = acquireLock({
      file,
      pid: 200,
      label: "slow",
      identify: async (pid) => {
        if (pid === 100) {
          sawDeadHolder.resolve();
          await firstDone.promise;
        }
        return identify(pid);
      },
    });
    await sawDeadHolder.promise;
    const fast = await acquire(300);
    firstDone.resolve();

    const results = [fast, await slow];
    expect(results.filter((result) => result.acquired)).toHaveLength(1);
  });

  it("does not release a lock that another process has taken over", async () => {
    const first = await acquire(100);
    processes.delete(100);
    await acquire(200);
    if (first.acquired) await first.release();
    expect(await readLockHolder(file, identify)).toMatchObject({ pid: 200 });
  });

  it("does not count a lock that is released while it is being read", async () => {
    const first = await acquire(100);
    const read = vi.spyOn(fs, "readFile").mockImplementationOnce(async () => {
      if (first.acquired) await first.release();
      throw Object.assign(new Error("gone"), { code: "ENOENT" });
    });
    expect(await readLockHolder(file, identify)).toBeNull();
    read.mockRestore();
  });

  it("surfaces a state directory that cannot be listed", async () => {
    await fs.writeFile(path.join(dir, "nested"), "");
    await expect(readLockHolder(file, identify)).rejects.toThrow(/ENOTDIR/);
  });
});
