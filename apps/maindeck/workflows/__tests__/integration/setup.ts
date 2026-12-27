import { Socket } from "node:net";
import { prisma } from "@maindeck/db";
import { afterAll, afterEach, beforeEach, vi } from "vitest";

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
  const [database] = await prisma.$queryRaw<{ name: string }[]>`
    SELECT current_database()::text AS name`;
  if (database?.name !== "maindeck_test") {
    throw new Error(
      `Integration tests only run against maindeck_test, but are connected to ${database?.name}.`,
    );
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
