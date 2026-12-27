const TEST_DATABASE_NAME = "maindeck_test";

type RawQueryClient = {
  $queryRaw<T>(
    query: TemplateStringsArray,
    ...values: unknown[]
  ): PromiseLike<T>;
};

export function resolveTestDatabaseUrl(): string {
  const url =
    process.env["TEST_DATABASE_URL"] ??
    `postgresql://maindeck:maindeck@localhost:5432/${TEST_DATABASE_NAME}`;
  const databaseName = new URL(url).pathname.slice(1);
  if (databaseName !== TEST_DATABASE_NAME) {
    throw new Error(
      `Integration tests truncate tables and only run against "${TEST_DATABASE_NAME}", but TEST_DATABASE_URL names "${databaseName}".`,
    );
  }
  return url;
}

export async function assertTestDatabase(
  client: RawQueryClient,
): Promise<void> {
  const [database] = await client.$queryRaw<{ name: string }[]>`
    SELECT current_database()::text AS name`;
  if (database?.name !== TEST_DATABASE_NAME) {
    throw new Error(
      `Integration tests only run against ${TEST_DATABASE_NAME}, but are connected to ${database?.name}.`,
    );
  }
}
