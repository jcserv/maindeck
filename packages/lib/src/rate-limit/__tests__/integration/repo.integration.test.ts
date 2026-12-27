import { prisma } from "@maindeck/db";
import { describe, expect, it } from "vitest";
import { deleteRateLimitsBefore, incrementRateLimit } from "../../repo";

const WINDOW_START = 1_800_000_000_000;

describe("incrementRateLimit", () => {
  it("counts every request of a window, including concurrent ones", async () => {
    const counts = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        incrementRateLimit("search:1.2.3.4", WINDOW_START, WINDOW_START + i),
      ),
    );

    expect(counts.toSorted((a, b) => a - b)).toEqual(
      Array.from({ length: 20 }, (_, i) => i + 1),
    );
  });

  it("starts again at one when the last request was in an earlier window", async () => {
    await incrementRateLimit("search:1.2.3.4", WINDOW_START, WINDOW_START + 5);
    await incrementRateLimit("search:1.2.3.4", WINDOW_START, WINDOW_START + 6);

    const next = WINDOW_START + 60_000;

    expect(await incrementRateLimit("search:1.2.3.4", next, next)).toBe(1);
    expect(await incrementRateLimit("search:1.2.3.4", next, next + 1)).toBe(2);
  });

  it("counts each key on its own", async () => {
    await incrementRateLimit("search:1.2.3.4", WINDOW_START, WINDOW_START);

    expect(
      await incrementRateLimit("search:5.6.7.8", WINDOW_START, WINDOW_START),
    ).toBe(1);
  });
});

describe("deleteRateLimitsBefore", () => {
  it("removes only the rows last used before the cutoff", async () => {
    await incrementRateLimit("stale", WINDOW_START, WINDOW_START);
    await incrementRateLimit("fresh", WINDOW_START, WINDOW_START + 1000);

    await deleteRateLimitsBefore(WINDOW_START + 1000);

    expect(await prisma.rateLimit.findMany({ select: { key: true } })).toEqual([
      { key: "fresh" },
    ]);
  });
});
