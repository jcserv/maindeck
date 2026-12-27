import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";

const MAINTENANCE_DATABASE_NAME = "postgres";
const TEST_DATABASE_NAME_PATTERN = /^maindeck_test(_[a-z0-9]+)?$/;

export const WORKSPACE_ROOT = resolve(import.meta.dirname, "../../..");

type RawQueryClient = {
  $queryRaw<T>(
    query: TemplateStringsArray,
    ...values: unknown[]
  ): PromiseLike<T>;
};

export function testDatabaseNameForCheckout(root: string): string {
  const hash = createHash("sha256")
    .update(realpathSync(root))
    .digest("hex")
    .slice(0, 8);
  return `maindeck_test_${hash}`;
}

export function databaseNameOf(url: string): string {
  return new URL(url).pathname.slice(1);
}

export function maintenanceDatabaseUrl(url: string): string {
  const maintenanceUrl = new URL(url);
  maintenanceUrl.pathname = `/${MAINTENANCE_DATABASE_NAME}`;
  return maintenanceUrl.href;
}

export function resolveTestDatabaseUrl(): string {
  const url =
    process.env["TEST_DATABASE_URL"] ??
    `postgresql://maindeck:maindeck@localhost:5432/${testDatabaseNameForCheckout(WORKSPACE_ROOT)}`;
  const databaseName = databaseNameOf(url);
  if (!TEST_DATABASE_NAME_PATTERN.test(databaseName)) {
    throw new Error(
      `Integration tests truncate tables and only run against a database named like ${TEST_DATABASE_NAME_PATTERN}, but TEST_DATABASE_URL names "${databaseName}".`,
    );
  }
  return url;
}

export async function assertTestDatabase(
  client: RawQueryClient,
): Promise<void> {
  const configuredUrl = process.env["DATABASE_URL"];
  const expected = configuredUrl ? databaseNameOf(configuredUrl) : undefined;
  const [database] = await client.$queryRaw<{ name: string }[]>`
    SELECT current_database()::text AS name`;
  const actual = database?.name;
  if (
    actual === undefined ||
    actual !== expected ||
    !TEST_DATABASE_NAME_PATTERN.test(actual)
  ) {
    throw new Error(
      `Integration tests only run against the test database named in DATABASE_URL (${expected}), which must match ${TEST_DATABASE_NAME_PATTERN}, but are connected to ${actual}.`,
    );
  }
}
