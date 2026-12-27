import { existsSync } from "node:fs";
import { testDatabaseNameForCheckout } from "./test-database.ts";

const CHECKOUT_DATABASE_NAME_PATTERN = /^maindeck_test_[0-9a-f]{8}$/;
const WORKTREE_LINE_PREFIX = "worktree ";

export function parseWorktreeRoots(porcelain: string): string[] {
  return porcelain
    .split("\n")
    .filter((line) => line.startsWith(WORKTREE_LINE_PREFIX))
    .map((line) => line.slice(WORKTREE_LINE_PREFIX.length));
}

export function selectStaleTestDatabases(
  databaseNames: readonly string[],
  checkoutRoots: readonly string[],
): string[] {
  const live = new Set(
    checkoutRoots.filter(existsSync).map(testDatabaseNameForCheckout),
  );
  return databaseNames.filter(
    (name) => CHECKOUT_DATABASE_NAME_PATTERN.test(name) && !live.has(name),
  );
}
