import { prisma } from "@maindeck/db";
import { assertTestDatabase } from "@maindeck/testutils/test-database";
import { beforeEach, vi } from "vitest";

vi.mock("next/cache", () => import("./next-cache"));

await assertTestDatabase(prisma);

beforeEach(async () => {
  await prisma.$transaction([
    prisma.user.deleteMany(),
    prisma.rateLimit.deleteMany(),
    prisma.card.deleteMany(),
    prisma.ingestLock.deleteMany(),
    prisma.ingestCheckpoint.deleteMany(),
    prisma.ingestDeckFailure.deleteMany(),
  ]);
});
