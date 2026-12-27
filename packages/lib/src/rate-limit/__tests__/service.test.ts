import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../repo", () => ({
  incrementRateLimit: vi.fn(),
  deleteRateLimitsBefore: vi.fn(),
}));
vi.mock("@maindeck/otel/logger", () => ({ logWarn: vi.fn() }));
vi.mock("next/server", () => ({
  after: vi.fn((task: () => Promise<void>) => {
    afterTasks.push(task);
  }),
}));

const afterTasks: (() => Promise<void>)[] = [];

async function runAfterTasks() {
  for (const task of afterTasks.splice(0)) await task();
}

import { deleteRateLimitsBefore, incrementRateLimit } from "../repo";
import { rateLimit } from "../service";

const incrementMock = vi.mocked(incrementRateLimit);
const pruneMock = vi.mocked(deleteRateLimitsBefore);

const WINDOW_START = 1_800_000_000_000 - (1_800_000_000_000 % 60_000);
const NOW = WINDOW_START + 15_000;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  incrementMock.mockReset();
  pruneMock.mockReset();
  afterTasks.length = 0;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("rateLimit", () => {
  it("allows a request within the limit and reports what is left of the window", async () => {
    incrementMock.mockResolvedValue(3);

    expect(await rateLimit("search:1.2.3.4", 5, 60)).toEqual({
      success: true,
      available: true,
      limit: 5,
      remaining: 2,
      resetSeconds: 45,
    });
    expect(incrementMock).toHaveBeenCalledWith("search:1.2.3.4", WINDOW_START, NOW);
  });

  it("rejects the request after the limit", async () => {
    incrementMock.mockResolvedValue(6);

    expect(await rateLimit("search:1.2.3.4", 5, 60)).toMatchObject({
      success: false,
      available: true,
      remaining: 0,
    });
  });

  it("allows the request and reports the limiter unavailable when the database fails", async () => {
    incrementMock.mockRejectedValue(new Error("connection refused"));

    expect(await rateLimit("search:1.2.3.4", 5, 60)).toEqual({
      success: true,
      available: false,
      limit: 5,
      remaining: 5,
      resetSeconds: 60,
    });
  });

  it("prunes rows idle for over an hour after the response, on the first request of a window only", async () => {
    incrementMock.mockResolvedValueOnce(1).mockResolvedValueOnce(2);

    await rateLimit("search:1.2.3.4", 5, 60);
    await rateLimit("search:1.2.3.4", 5, 60);

    expect(pruneMock).not.toHaveBeenCalled();
    await runAfterTasks();

    expect(pruneMock).toHaveBeenCalledExactlyOnceWith(NOW - 60 * 60 * 1000);
  });

  it("contains a prune failure", async () => {
    incrementMock.mockResolvedValue(1);
    pruneMock.mockRejectedValue(new Error("deadlock detected"));

    await rateLimit("search:1.2.3.4", 5, 60);

    await expect(runAfterTasks()).resolves.toBeUndefined();
  });
});
