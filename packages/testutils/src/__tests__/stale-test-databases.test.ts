import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  parseWorktreeRoots,
  selectStaleTestDatabases,
} from "../stale-test-databases";
import { testDatabaseNameForCheckout } from "../test-database";

describe("parseWorktreeRoots", () => {
  it("reads every worktree path, including ones with spaces", () => {
    const porcelain = [
      "worktree /repos/maindeck",
      "HEAD ef72b6c712ef7cc91910fd226080356e37d8642f",
      "branch refs/heads/main",
      "",
      "worktree /repos/work trees/maindeck fix",
      "HEAD 2af4431000000000000000000000000000000000",
      "detached",
      "",
    ].join("\n");

    expect(parseWorktreeRoots(porcelain)).toEqual([
      "/repos/maindeck",
      "/repos/work trees/maindeck fix",
    ]);
  });
});

describe("selectStaleTestDatabases", () => {
  it("selects only per-checkout databases whose checkout is gone", () => {
    const live = mkdtempSync(join(tmpdir(), "maindeck-checkout-"));
    const removed = mkdtempSync(join(tmpdir(), "maindeck-checkout-"));
    const liveName = testDatabaseNameForCheckout(live);
    const removedName = testDatabaseNameForCheckout(removed);
    rmSync(removed, { recursive: true });
    try {
      expect(
        selectStaleTestDatabases(
          [
            "maindeck_dev",
            "maindeck_test",
            "maindeck_test_custom",
            liveName,
            removedName,
          ],
          [live, removed],
        ),
      ).toEqual([removedName]);
    } finally {
      rmSync(live, { recursive: true });
    }
  });
});
