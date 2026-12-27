import "server-only";
import { prisma } from "@maindeck/db";

export async function incrementRateLimit(
  key: string,
  windowStartMs: number,
  nowMs: number,
): Promise<number> {
  const rows = await prisma.$queryRaw<{ count: number }[]>`
    INSERT INTO rate_limit (id, key, count, last_request)
    VALUES (gen_random_uuid()::text, ${key}, 1, ${BigInt(nowMs)})
    ON CONFLICT (key) DO UPDATE SET
      count = CASE
        WHEN rate_limit.last_request < ${BigInt(windowStartMs)} THEN 1
        ELSE rate_limit.count + 1
      END,
      last_request = EXCLUDED.last_request
    RETURNING count
  `;
  return rows[0]!.count;
}

export function deleteRateLimitsBefore(cutoffMs: number) {
  return prisma.rateLimit.deleteMany({
    where: { lastRequest: { lt: BigInt(cutoffMs) } },
  });
}
