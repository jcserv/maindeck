import "server-only";
import { prisma } from "@maindeck/db";
import type { Prisma } from "@maindeck/db/generated/prisma/client";

export type DbClient = Prisma.TransactionClient;

export function withTransaction<T>(
  fn: (tx: DbClient) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(fn);
}
