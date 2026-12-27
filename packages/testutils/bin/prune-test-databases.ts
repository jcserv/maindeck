import { execFileSync } from "node:child_process";
import pg from "pg";
import {
  parseWorktreeRoots,
  selectStaleTestDatabases,
} from "../src/stale-test-databases.ts";
import {
  resolveTestDatabaseUrl,
  WORKSPACE_ROOT,
} from "../src/test-database.ts";

const DROP_FLAG = "--drop";

const drop = process.argv.includes(DROP_FLAG);
const maintenanceUrl = new URL(resolveTestDatabaseUrl());
maintenanceUrl.pathname = "/postgres";

const checkoutRoots = parseWorktreeRoots(
  execFileSync("git", ["worktree", "list", "--porcelain"], {
    cwd: WORKSPACE_ROOT,
    encoding: "utf8",
  }),
);

const client = new pg.Client({ connectionString: maintenanceUrl.href });
await client.connect();
try {
  const { rows } = await client.query<{ datname: string }>(
    "SELECT datname FROM pg_database WHERE NOT datistemplate ORDER BY datname",
  );
  const stale = selectStaleTestDatabases(
    rows.map((row) => row.datname),
    checkoutRoots,
  );
  if (stale.length === 0) {
    console.log("No stale test databases.");
  }
  for (const name of stale) {
    if (drop) {
      await client.query(`DROP DATABASE ${client.escapeIdentifier(name)}`);
      console.log(`Dropped ${name}`);
    } else {
      console.log(`Stale: ${name}`);
    }
  }
  if (stale.length > 0 && !drop) {
    console.log(`Dry run. Pass ${DROP_FLAG} to drop the databases listed.`);
  }
} finally {
  await client.end();
}
