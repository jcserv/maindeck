import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { checkMigrations } from "#cdc/migration-check";

const ROOT = join(import.meta.dirname, "../../..");
const MIGRATIONS = "packages/db/prisma/migrations";

const baseRef = process.argv[2];
if (!baseRef) {
  console.error("Usage: node apps/cdc/bin/check-migrations.ts <base-ref>");
  process.exit(2);
}

const excludedTables = parseEnv(readFileSync(join(ROOT, "apps/cdc/config.env"), "utf8"))[
  "CDC_EXCLUDED_TABLES"
];
if (!excludedTables) throw new Error("CDC_EXCLUDED_TABLES is not set in apps/cdc/config.env");
const excluded = new Set(excludedTables.split(",").map((table) => `public.${table.trim()}`));

const changed = new Set(
  execFileSync(
    "git",
    [
      "diff",
      "--name-only",
      "--no-renames",
      "--diff-filter=AM",
      "--end-of-options",
      baseRef,
      "--",
      MIGRATIONS,
    ],
    { cwd: ROOT, encoding: "utf8" },
  )
    .split("\n")
    .filter((path) => path.endsWith("/migration.sql"))
    .map((path) => path.split("/").at(-2)!),
);

const migrations = readdirSync(join(ROOT, MIGRATIONS), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map(({ name }) => name)
  .sort()
  .map((name) => ({
    name,
    sql: readFileSync(join(ROOT, MIGRATIONS, name, "migration.sql"), "utf8"),
  }));

const models = new Set(
  readdirSync(join(ROOT, "dbt/models/staging"))
    .filter((file) => file.startsWith("stg_") && file.endsWith(".sql"))
    .map((file) => `public.${file.slice("stg_".length, -".sql".length)}`),
);

const findings = (
  await checkMigrations(
    migrations,
    (table) => table.startsWith("public.") && !excluded.has(table),
    (table) => models.has(table),
  )
).filter(({ migration }) => changed.has(migration));

const counts = { block: 0, flag: 0, pass: 0, unclassified: 0 };
for (const { migration, statement, change, classification, action } of findings) {
  counts[classification] += 1;
  if (classification === "pass") continue;
  console.log(
    `[${classification}] ${migration}\n  ${change}\n  Action: ${action}\n  ${statement.replaceAll("\n", "\n  ")}\n`,
  );
  if (process.env["GITHUB_ACTIONS"]) {
    const level = classification === "flag" ? "warning" : "error";
    console.log(
      `::${level} file=${MIGRATIONS}/${migration}/migration.sql::${change}. ${action}`,
    );
  }
}

console.log(
  `Checked ${changed.size} migration(s) against ${baseRef}: ` +
    Object.entries(counts)
      .map(([classification, count]) => `${count} ${classification}`)
      .join(", "),
);
process.exitCode = counts.block + counts.unclassified > 0 ? 1 : 0;
