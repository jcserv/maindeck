import { prisma } from "@maindeck/db";
import {
  seedPrinting,
  seedUser,
} from "@maindeck/lib/__tests__/integration/fixtures";
import { describe, expect, it } from "vitest";
import { upsertOwnedHolding } from "../../repo";

describe("upsertOwnedHolding", () => {
  it("replaces the quantity of one finish and leaves the other finish alone", async () => {
    const user = await seedUser();
    const printing = await seedPrinting();
    const nonfoil = { userId: user.id, printingId: printing.id, isFoil: false };
    await upsertOwnedHolding(nonfoil, 4);
    await upsertOwnedHolding({ ...nonfoil, isFoil: true }, 1);

    await upsertOwnedHolding(nonfoil, 2);

    expect(
      await prisma.holding.findMany({
        select: { isFoil: true, quantity: true },
        orderBy: { isFoil: "asc" },
      }),
    ).toEqual([
      { isFoil: false, quantity: 2 },
      { isFoil: true, quantity: 1 },
    ]);
  });
});
