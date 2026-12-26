import { prisma } from "@maindeck/db";
import { getBatchStorage } from "@maindeck/lib/staging/index";
import { describe, expect, it } from "vitest";
import { start } from "workflow/api";
import {
  listSteps,
  stubNetwork,
} from "@/workflows/__tests__/integration/harness";
import { preconIngestWorkflow } from "@/workflows/precon/ingest";
import { PRECON_SOURCE } from "@/workflows/precon/steps";
import { SCRYFALL_SOURCE } from "@/workflows/scryfall/steps";

const MTGJSON = "https://mtgjson.com/api/v5";

describe("preconIngestWorkflow when every deck fetch fails", () => {
  it("fails the run, releases the lock, cleans staging, and keeps the prior checkpoint", async () => {
    await prisma.ingestCheckpoint.createMany({
      data: [
        { source: SCRYFALL_SOURCE, updatedAt: "2026-01-01" },
        { source: PRECON_SOURCE, updatedAt: "5.0.0" },
      ],
    });
    const storage = getBatchStorage<string>("precon");
    let lockHolder: string | undefined;
    stubNetwork({
      [`${MTGJSON}/Meta.json`]: () =>
        Response.json({ data: { version: "5.0.1", date: "2026-01-02" } }),
      [`${MTGJSON}/DeckList.json`]: () =>
        Response.json({
          data: [
            {
              code: "TST",
              fileName: "Gone_TST",
              name: "Gone",
              releaseDate: "2026-01-01",
            },
          ],
        }),
      [`${MTGJSON}/decks/Gone_TST.json`]: async () => {
        const lock = await prisma.ingestLock.findUniqueOrThrow({
          where: { source: PRECON_SOURCE },
        });
        lockHolder = lock.workflowId;
        await storage.writeBatch(lock.workflowId, 0, ["staged"]);
        return new Response(null, { status: 404 });
      },
    });

    const run = await start(preconIngestWorkflow, []);

    await expect(run.returnValue).rejects.toThrow(
      "precon ingest aborted: every fetch failed (1)",
    );
    expect(lockHolder).toBe(run.runId);
    expect(await prisma.ingestLock.count()).toBe(0);
    await expect(storage.readBatch(run.runId, 0)).rejects.toThrow("ENOENT");
    expect(
      await prisma.ingestCheckpoint.findUniqueOrThrow({
        where: { source: PRECON_SOURCE },
      }),
    ).toMatchObject({ updatedAt: "5.0.0" });
    expect(await listSteps(run.runId)).toEqual(
      [
        "acquireIngestLock",
        "cleanupPreconStaging",
        "downloadAndStagePrecons",
        "fetchPreconManifest",
        "getLastCheckpoint",
        "releaseIngestLock",
        "scryfallCheckpointFreshEnough",
      ].map((name) => ({ name, status: "completed", attempt: 1 })),
    );
  });
});
