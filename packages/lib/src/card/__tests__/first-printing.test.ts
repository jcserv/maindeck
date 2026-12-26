import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@maindeck/db", () => ({
  prisma: { $queryRaw: vi.fn() },
}));

import { prisma } from "@maindeck/db";
import { getFirstPrintings } from "../first-printing";

const mockQueryRaw = vi.mocked(prisma.$queryRaw);

describe("getFirstPrintings", () => {
  beforeEach(() => {
    mockQueryRaw.mockReset();
  });

  it("skips the database when there are no cards", async () => {
    await expect(getFirstPrintings([])).resolves.toEqual(new Map());
    expect(mockQueryRaw).not.toHaveBeenCalled();
  });

  it("queries each card once and keys printings by card id", async () => {
    const printing = {
      id: 10,
      imageUri: "front.jpg",
      backImageUri: null,
      priceUsd: 1.5,
      priceUsdFoil: null,
    };
    mockQueryRaw.mockResolvedValue([{ cardId: 1, ...printing }]);

    const result = await getFirstPrintings([1, 2, 1]);

    expect(result).toEqual(new Map([[1, printing]]));
    expect(mockQueryRaw).toHaveBeenCalledWith(
      expect.objectContaining({ values: [[1, 2]] }),
    );
  });
});
