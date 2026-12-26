import "server-only";
import { prisma } from "@maindeck/db";
import type { DbClient } from "@maindeck/lib/db/repo";

type HoldingKey = { userId: string; printingId: number; isFoil: boolean };

export function deleteHolding(key: HoldingKey, db: DbClient = prisma) {
  return db.holding.deleteMany({ where: key });
}

export function upsertOwnedHolding(
  key: HoldingKey,
  quantity: number,
  db: DbClient = prisma,
) {
  return db.holding.upsert({
    where: { userId_printingId_isFoil: key },
    create: { ...key, state: "OWNED", quantity },
    update: { state: "OWNED", quantity },
  });
}
