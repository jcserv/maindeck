import { Socket } from "node:net";
import { prisma } from "@maindeck/db";
import { afterAll, afterEach, beforeEach, vi } from "vitest";

const MIGRATE_COMMAND =
  "DATABASE_URL=postgresql://maindeck:maindeck@localhost:5432/maindeck_test pnpm --filter @maindeck/db migrate:deploy";
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

vi.mock("next/cache", () => ({ revalidateTag: vi.fn() }));

const connect = Socket.prototype.connect;
Socket.prototype.connect = function (this: Socket, ...args: unknown[]) {
  const [target, hostArgument] = args.flat();
  const host =
    typeof target === "object" && target !== null && "host" in target
      ? target.host
      : hostArgument;
  if (typeof host === "string" && !LOOPBACK_HOSTS.has(host)) {
    throw new Error(`Integration tests must not open a connection to ${host}`);
  }
  return Reflect.apply(connect, this, args) as Socket;
} as typeof connect;

async function assertTestDatabase(): Promise<void> {
  let rows: { name: string; migrated: boolean }[];
  try {
    rows = await prisma.$queryRaw`
      SELECT current_database()::text AS name,
        to_regclass('public.ingest_lock') IS NOT NULL AS migrated`;
  } catch (cause) {
    throw new Error(
      `Integration tests need the local Postgres database maindeck_test. Run "pnpm db:up", then "${MIGRATE_COMMAND}".`,
      { cause },
    );
  }
  const [database] = rows;
  if (database?.name !== "maindeck_test") {
    throw new Error(
      `Integration tests only run against maindeck_test, but are connected to ${database?.name}.`,
    );
  }
  if (!database.migrated) {
    throw new Error(`maindeck_test has no schema. Run "${MIGRATE_COMMAND}".`);
  }
}

await assertTestDatabase();

beforeEach(async () => {
  await prisma.$executeRaw`
    TRUNCATE ingest_lock, ingest_checkpoint, ingest_deck_failure, card CASCADE`;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

afterAll(async () => {
  await prisma.$disconnect();
});
