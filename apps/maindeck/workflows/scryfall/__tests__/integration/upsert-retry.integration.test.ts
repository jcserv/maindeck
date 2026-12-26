import { prisma } from "@maindeck/db";
import { insertPrintings } from "@maindeck/lib/ingest/repo";
import { describe, expect, it, vi } from "vitest";
import { start } from "workflow/api";
import {
  listSteps,
  scryfallRoutes,
  stubNetwork,
} from "@/workflows/__tests__/integration/harness";
import { scryfallIngestWorkflow } from "@/workflows/scryfall/ingest";
import { SCRYFALL_SOURCE } from "@/workflows/scryfall/steps";

vi.mock("@maindeck/lib/ingest/repo", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@maindeck/lib/ingest/repo")>();
  return { ...actual, insertPrintings: vi.fn(actual.insertPrintings) };
});

async function readCheckpoint() {
  const row = await prisma.ingestCheckpoint.findUnique({
    where: { source: SCRYFALL_SOURCE },
  });
  return row?.updatedAt;
}

describe("scryfallIngestWorkflow when upsertBatch fails once", () => {
  it("retries over the partial write and advances the checkpoint only after the retry", async () => {
    await prisma.ingestCheckpoint.create({
      data: { source: SCRYFALL_SOURCE, updatedAt: "2026-01-01" },
    });
    stubNetwork(scryfallRoutes({ updatedAt: "2026-01-02", cardCount: 3 }));
    const insert = vi.mocked(insertPrintings).getMockImplementation()!;
    const checkpointAtAttempt: (string | undefined)[] = [];
    vi.mocked(insertPrintings)
      .mockImplementationOnce((async () => {
        checkpointAtAttempt.push(await readCheckpoint());
        throw new Error("connection reset");
      }) as unknown as typeof insertPrintings)
      .mockImplementationOnce((async (
        data: Parameters<typeof insertPrintings>[0],
      ) => {
        checkpointAtAttempt.push(await readCheckpoint());
        return insert(data);
      }) as unknown as typeof insertPrintings);

    const run = await start(scryfallIngestWorkflow, []);

    expect(await run.returnValue).toMatchObject({
      updatedAt: "2026-01-02",
      printingsInserted: 3,
    });
    expect(checkpointAtAttempt).toEqual(["2026-01-01", "2026-01-01"]);
    expect(await readCheckpoint()).toBe("2026-01-02");
    expect(await prisma.card.count()).toBe(3);
    expect(await prisma.printing.count()).toBe(3);
    const steps = await listSteps(run.runId);
    expect(steps.filter((step) => step.attempt > 1)).toEqual([
      { name: "upsertBatch", status: "completed", attempt: 2 },
    ]);
  });
});
