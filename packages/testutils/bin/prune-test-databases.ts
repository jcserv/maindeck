import { execFileSync } from "node:child_process";
import pg from "pg";
import {
  parseWorktreeRoots,
  selectStaleTestDatabases,
} from "../src/stale-test-databases.ts";
import {
  maintenanceDatabaseUrl,
  resolveTestDatabaseUrl,
  WORKSPACE_ROOT,
} from "../src/test-database.ts";

const DROP_FLAG = "--drop";

const drop = process.argv.includes(DROP_FLAG);

const checkoutRoots = parseWorktreeRoots(
  execFileSync("git", ["worktree", "list", "--porcelain"], {
    cwd: WORKSPACE_ROOT,
    encoding: "utf8",
  }),
);

const client = new pg.Client({
  connectionString: maintenanceDatabaseUrl(resolveTestDatabaseUrl()),
});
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
  const skipped: string[] = [];
  for (const name of stale) {
    if (drop) {
      try {
        await client.query(`DROP DATABASE ${client.escapeIdentifier(name)}`);
        console.log(`Dropped ${name}`);
      } catch (error) {
        skipped.push(name);
        console.error(
          `Skipped ${name}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    } else {
      console.log(`Stale: ${name}`);
    }
  }
  if (stale.length > 0 && !drop) {
    console.log(
      "Stale means no live worktree of this repository uses the database. A database that belongs to another clone on this Postgres server is listed too, and that clone recreates it on its next run.",
    );
    console.log(`Dry run. Pass ${DROP_FLAG} to drop the databases listed.`);
  }
  if (skipped.length > 0) {
    console.error(
      `Could not drop ${skipped.length} of ${stale.length}: ${skipped.join(", ")}`,
    );
    process.exitCode = 1;
  }
} finally {
  await client.end();
}
