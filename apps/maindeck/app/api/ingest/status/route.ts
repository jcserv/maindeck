import { getWorld } from "workflow/runtime";
import { parseWorkflowName } from "workflow/observability";
import { prisma } from "@maindeck/db";
import { getEnv } from "@maindeck/utils/env";
import { PRECON_SOURCE } from "@/workflows/precon/steps";
import { SCRYFALL_SOURCE } from "@/workflows/scryfall/steps";
import { bearerMatches } from "../_auth";

// External monitors (and operators) need to alert on ingest failures separately
// from the cron handoff. Cron success only means `start()` enqueued a run; the
// run itself can still fail without surfacing in the Vercel cron dashboard.
//
// This route surfaces the latest few runs of the two ingest workflows so a
// monitor can poll for `status === "failed"` (or `"running"` past the expected
// duration) and page accordingly.
//
// Refs:
// - node_modules/workflow/docs/api-reference/workflow-api/world/storage.mdx
// - node_modules/workflow/docs/api-reference/workflow-api/world/observability.mdx

const CHECKPOINT_SOURCES = {
  scryfallIngestWorkflow: SCRYFALL_SOURCE,
  preconIngestWorkflow: PRECON_SOURCE,
} as const;
const WORKFLOWS = Object.keys(CHECKPOINT_SOURCES) as Array<
  keyof typeof CHECKPOINT_SOURCES
>;
const PER_WORKFLOW_LIMIT = 5;
// Cap how many runs we scan from storage. Recent runs come first under
// `sortOrder: 'desc'`, so this is a hard ceiling on work, not a correctness
// constraint. Well above PER_WORKFLOW_LIMIT * WORKFLOWS.length so a noisy
// neighbour workflow can't starve us.
const SCAN_LIMIT = 50;

type RunSummary = {
  runId: string;
  status: string;
  startedAt: string | null;
  completedAt: string | null;
};

type CheckpointSummary = { version: string; committedAt: string };

function isAuthorized(header: string | null): boolean {
  const env = getEnv();
  if (bearerMatches(header, env.CRON_SECRET)) return true;
  return (
    env.INGEST_STATUS_SECRET !== undefined &&
    bearerMatches(header, env.INGEST_STATUS_SECRET)
  );
}

export async function GET(req: Request) {
  if (!isAuthorized(req.headers.get("authorization"))) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const world = getWorld();
  const [result, checkpointRows] = await Promise.all([
    world.runs.list({
      pagination: { limit: SCAN_LIMIT, sortOrder: "desc" },
      resolveData: "none",
    }),
    prisma.ingestCheckpoint.findMany({
      where: { source: { in: Object.values(CHECKPOINT_SOURCES) } },
    }),
  ]);

  const grouped: Record<string, RunSummary[]> = Object.fromEntries(
    WORKFLOWS.map((name) => [name, []]),
  );

  for (const run of result.data) {
    const parsed = parseWorkflowName(run.workflowName);
    const shortName = parsed?.shortName;
    if (!shortName) continue;
    const bucket = grouped[shortName];
    if (!bucket || bucket.length >= PER_WORKFLOW_LIMIT) continue;
    bucket.push({
      runId: run.runId,
      status: run.status,
      startedAt: run.startedAt ? run.startedAt.toISOString() : null,
      completedAt: run.completedAt ? run.completedAt.toISOString() : null,
    });
  }

  const checkpoints: Record<string, CheckpointSummary | null> =
    Object.fromEntries(
      WORKFLOWS.map((name) => {
        const row = checkpointRows.find(
          (r) => r.source === CHECKPOINT_SOURCES[name],
        );
        return [
          name,
          row
            ? { version: row.updatedAt, committedAt: row.ranAt.toISOString() }
            : null,
        ];
      }),
    );

  return Response.json({ workflows: grouped, checkpoints });
}
