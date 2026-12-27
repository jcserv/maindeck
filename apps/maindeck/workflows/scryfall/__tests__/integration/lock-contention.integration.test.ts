import { prisma } from "@maindeck/db";
import { describe, expect, it } from "vitest";
import { start } from "workflow/api";
import {
  listSteps,
  scryfallRoutes,
  stubNetwork,
} from "@/workflows/__tests__/integration/harness";
import { scryfallIngestWorkflow } from "@/workflows/scryfall/ingest";
import { SCRYFALL_SOURCE } from "@/workflows/scryfall/steps";

function seedLock(ageMinutes: number) {
  return prisma.ingestLock.create({
    data: {
      source: SCRYFALL_SOURCE,
      workflowId: "wrun_other",
      acquiredAt: new Date(Date.now() - ageMinutes * 60_000),
    },
  });
}

describe("scryfallIngestWorkflow when another run holds the lock", () => {
  it("skips without cleaning up or releasing the other run's fresh lock", async () => {
    const lock = await seedLock(29);
    stubNetwork(scryfallRoutes({ updatedAt: "2026-01-02", cardCount: 1 }));

    const run = await start(scryfallIngestWorkflow, []);

    expect(await run.returnValue).toEqual({
      skipped: true,
      reason: "another ingest run holds the lock",
      updatedAt: "2026-01-02",
    });
    expect(await prisma.ingestLock.findMany()).toEqual([lock]);
    expect((await listSteps(run.runId)).map((step) => step.name)).toEqual([
      "acquireIngestLock",
      "fetchBulkManifest",
      "getLastCheckpoint",
    ]);
  });

  it("takes over a stale lock, ingests, and releases it", async () => {
    await seedLock(31);
    let holderDuringDownload: string | undefined;
    stubNetwork(
      scryfallRoutes({
        updatedAt: "2026-01-02",
        cardCount: 1,
        onDownload: async () => {
          const lock = await prisma.ingestLock.findUniqueOrThrow({
            where: { source: SCRYFALL_SOURCE },
          });
          holderDuringDownload = lock.workflowId;
        },
      }),
    );

    const run = await start(scryfallIngestWorkflow, []);

    expect(await run.returnValue).toMatchObject({ cardsInserted: 1 });
    expect(holderDuringDownload).toBe(run.runId);
    expect(await prisma.ingestLock.count()).toBe(0);
  });
});
