import { prisma } from "@maindeck/db";
import { assertTestDatabase } from "@maindeck/testutils/test-database";
import { beforeEach } from "vitest";

await assertTestDatabase(prisma);

beforeEach(async () => {
  await prisma.$transaction([
    prisma.user.deleteMany(),
    prisma.card.deleteMany(),
    prisma.ingestLock.deleteMany(),
    prisma.ingestCheckpoint.deleteMany(),
    prisma.ingestDeckFailure.deleteMany(),
  ]);
});
