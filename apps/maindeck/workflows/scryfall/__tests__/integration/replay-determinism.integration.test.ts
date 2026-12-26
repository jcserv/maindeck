import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { prisma } from "@maindeck/db";
import { insertCards } from "@maindeck/lib/ingest/repo";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { start } from "workflow/api";
import { createWorld, setWorld } from "workflow/runtime";
import {
  BULK_DOWNLOAD_URL,
  listSteps,
  scryfallRoutes,
  stubNetwork,
} from "@/workflows/__tests__/integration/harness";
import { scryfallIngestWorkflow } from "@/workflows/scryfall/ingest";

vi.mock("@maindeck/lib/ingest/repo", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@maindeck/lib/ingest/repo")>();
  return { ...actual, insertCards: vi.fn(actual.insertCards) };
});

type Handler = (request: Request) => Promise<Response>;
type LocalWorld = ReturnType<typeof createWorld> & {
  registerHandler(prefix: string, handler: Handler): void;
};

const CARD_COUNT = 2001;
const LAST_CARD = `Test Card ${CARD_COUNT - 1}`;

async function loadHandler(bundle: string): Promise<Handler> {
  const url = pathToFileURL(join(process.cwd(), ".workflow-vitest", bundle));
  const { POST } = (await import(url.href)) as { POST: Handler };
  return POST;
}

async function bootWorld(): Promise<LocalWorld> {
  const world = createWorld() as LocalWorld;
  world.registerHandler("__wkf_workflow_", await loadHandler("workflows.mjs"));
  world.registerHandler("__wkf_step_", await loadHandler("steps.mjs"));
  setWorld(world);
  await world.start?.();
  return world;
}

function killWorld(world: LocalWorld): void {
  const never = () => new Promise<Response>(() => {});
  world.registerHandler("__wkf_workflow_", never);
  world.registerHandler("__wkf_step_", never);
}

describe("scryfallIngestWorkflow when the process dies between batches", () => {
  let dataDir: string;

  beforeEach(async () => {
    dataDir = await mkdtemp(join(tmpdir(), "maindeck-workflow-data-"));
    vi.stubEnv("WORKFLOW_LOCAL_DATA_DIR", dataDir);
  });

  afterEach(async () => {
    await rm(dataDir, { recursive: true, force: true });
  });

  it("resumes from the event log with the stats of an uninterrupted run", async () => {
    const requests = stubNetwork(
      scryfallRoutes({ updatedAt: "2026-01-02", cardCount: CARD_COUNT }),
    );
    const world = await bootWorld();
    const cleanStats = await (
      await start(scryfallIngestWorkflow, [])
    ).returnValue;
    expect(cleanStats).toMatchObject({ cardsInserted: CARD_COUNT });
    await prisma.$executeRaw`TRUNCATE ingest_checkpoint, card CASCADE`;
    requests.length = 0;

    const insert = vi.mocked(insertCards).getMockImplementation()!;
    vi.mocked(insertCards).mockImplementation(((
      data: Parameters<typeof insertCards>[0],
    ) =>
      data.some((card) => card.name === LAST_CARD)
        ? new Promise(() => {})
        : insert(data)) as unknown as typeof insertCards);
    const run = await start(scryfallIngestWorkflow, []);
    await vi.waitFor(
      async () => {
        const batches = (await listSteps(run.runId)).filter(
          (step) => step.name === "upsertBatch",
        );
        expect(batches.map((step) => step.status).sort()).toEqual([
          "completed",
          "running",
        ]);
      },
      { timeout: 30_000, interval: 50 },
    );
    expect(await prisma.card.count()).toBe(CARD_COUNT - 1);

    killWorld(world);
    vi.mocked(insertCards).mockImplementation(insert);
    await bootWorld();

    expect(await run.returnValue).toEqual(cleanStats);
    expect(await prisma.card.count()).toBe(CARD_COUNT);
    expect(requests.filter((url) => url === BULK_DOWNLOAD_URL)).toHaveLength(1);
    const steps = await listSteps(run.runId);
    expect(steps.filter((step) => step.attempt > 1)).toEqual([
      { name: "upsertBatch", status: "completed", attempt: 2 },
    ]);
  });
});
