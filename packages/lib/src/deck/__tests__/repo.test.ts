import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@maindeck/db", () => ({
  prisma: { $queryRaw: vi.fn() },
}));

import { prisma } from "@maindeck/db";
import { getForkAncestorIds } from "../repo";

const mockQueryRaw = vi.mocked(prisma.$queryRaw);

const DECK_ID = "deck-leaf";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("getForkAncestorIds", () => {
  it("returns only ancestor IDs in closest-first order", async () => {
    mockQueryRaw.mockResolvedValue([
      { id: "parent", depth: 1 },
      { id: "grandparent", depth: 2 },
    ] as never);

    const ids = await getForkAncestorIds(DECK_ID);

    expect(ids).toEqual(["parent", "grandparent"]);
  });

  it("issues a single SQL round-trip and respects the maxDepth cap of 5", async () => {
    mockQueryRaw.mockResolvedValue([] as never);

    await getForkAncestorIds(DECK_ID, 5);

    expect(mockQueryRaw).toHaveBeenCalledTimes(1);
    const args = mockQueryRaw.mock.calls[0]!;
    expect(args[1]).toBe(DECK_ID);
    expect(args[2]).toBe(5);
  });

  it("defaults the depth cap to 5 when not specified", async () => {
    mockQueryRaw.mockResolvedValue([] as never);

    await getForkAncestorIds(DECK_ID);

    const args = mockQueryRaw.mock.calls[0]!;
    expect(args[2]).toBe(5);
  });
});
