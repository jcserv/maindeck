import { revalidateTag } from "next/cache";
import { getWritable } from "workflow";
import { prisma } from "@maindeck/db";
import { intakeDecklist } from "@maindeck/lib/deck/io/intake";
import {
  publicDecksTag,
  userDecksTag,
} from "@maindeck/lib/deck/cache-tags";
import type { Prisma } from "@maindeck/db/generated/prisma/client";
import { Format, Visibility } from "@maindeck/db/generated/prisma/enums";
import {
  buildDecklistText,
  classifyPrecon,
  hashDeckContent,
  type PreconRejection,
  mapMtgjsonTypeToFormat,
} from "@maindeck/lib/precon/map";
import {
  fetchMtgjsonDeck,
  fetchMtgjsonDeckList,
  fetchMtgjsonMeta,
  type MtgjsonDeckIndexEntry,
} from "@maindeck/adapter-mtgjson/client";
import { withWorkflowErrors } from "@maindeck/lib/ingest/workflow-errors";
import { getBatchStorage } from "@maindeck/lib/staging/index";
import { logInfo, logWarn } from "@maindeck/utils/telemetry";
import { runWithConcurrency } from "@maindeck/utils/concurrency";
import { SCRYFALL_SOURCE } from "@/workflows/scryfall/steps";

export const PRECON_SOURCE = "mtgjson:decks";
// PRECON_SOURCE identifies the ingest run on `IngestCheckpoint`;
// MTGJSON_ORIGIN identifies a deck's external origin on `Deck` and
// `IngestDeckFailure`. They intentionally differ.
const MTGJSON_ORIGIN = "mtgjson";

const BATCH = 50;
const FETCH_CONCURRENCY = 16;
const STAGE_WRITE_CONCURRENCY = 8;
const DECK_CONCURRENCY = 2;
const SCRYFALL_FRESHNESS_MAX_MS = 14 * 24 * 60 * 60 * 1000; // 14 days
const WOTC_USER_ID = "wotc";

export type PreconBatchStats = {
  decksInserted: number;
  decksUpdated: number;
  decksUnchanged: number;
  decksFailed: number;
  cardsUnmatched: number;
};

export function emptyPreconStats(): PreconBatchStats {
  return {
    decksInserted: 0,
    decksUpdated: 0,
    decksUnchanged: 0,
    decksFailed: 0,
    cardsUnmatched: 0,
  };
}

export type PreconDeckBatch = {
  fileName: string;
  code: string;
  name: string;
  releaseDate: string;
  type: string;
  contentHash: string;
  decklistText: string;
};

type SkipDetail = {
  code: string;
  name: string;
  type: string;
  rejection: Extract<PreconRejection, { ok: false }>;
};

type PreconManifest = {
  version: string;
  deckIndex: MtgjsonDeckIndexEntry[];
};

export async function fetchPreconManifest(): Promise<PreconManifest> {
  "use step";
  const [meta, deckIndex] = await Promise.all([
    withWorkflowErrors(fetchMtgjsonMeta()),
    withWorkflowErrors(fetchMtgjsonDeckList()),
  ]);
  return { version: meta.version, deckIndex };
}

// New precon releases reference cards that won't resolve until Scryfall has
// been ingested. Bail early if the Scryfall checkpoint is too old — better to
// skip a run than write a deck full of unmatched names.
export async function scryfallCheckpointFreshEnough(): Promise<boolean> {
  "use step";
  const row = await prisma.ingestCheckpoint.findUnique({
    where: { source: SCRYFALL_SOURCE },
    select: { ranAt: true },
  });
  if (!row) return false;
  return Date.now() - row.ranAt.getTime() < SCRYFALL_FRESHNESS_MAX_MS;
}


export async function downloadAndStagePrecons(
  deckIndex: MtgjsonDeckIndexEntry[],
  runId: string,
): Promise<{
  totalBatches: number;
  failedFetches: number;
  skippedNonPlayable: number;
}> {
  "use step";
  const storage = getBatchStorage<PreconDeckBatch>("precon");

  type FetchResult =
    | { ok: true; batch: PreconDeckBatch }
    | { ok: false; code: string; skipped: SkipDetail }
    | { ok: false; code: string; fileName: string; err: unknown };

  const results = await runWithConcurrency<MtgjsonDeckIndexEntry, FetchResult>(
    deckIndex,
    FETCH_CONCURRENCY,
    async (entry) => {
      try {
        // Per-fetch failures are caught below and counted as `failedFetches`
        // (the per-deck file-missing case is normal — mtgjson
        // occasionally lists decks whose files 404). Classifying still helps
        // operators distinguish "this single deck is gone forever" (4xx FatalError)
        // from "mtgjson is having a moment" (5xx RetryableError) in logs.
        const file = await withWorkflowErrors(fetchMtgjsonDeck(entry.fileName));
        const verdict = classifyPrecon(file);
        if (!verdict.ok) {
          return {
            ok: false,
            code: entry.code,
            skipped: {
              code: file.code,
              name: file.name,
              type: file.type,
              rejection: verdict,
            },
          };
        }
        const decklistText = buildDecklistText(file);
        return {
          ok: true,
          batch: {
            fileName: entry.fileName,
            code: file.code,
            name: file.name,
            releaseDate: file.releaseDate,
            type: file.type,
            contentHash: hashDeckContent(decklistText),
            decklistText,
          },
        };
      } catch (err) {
        return { ok: false, code: entry.code, fileName: entry.fileName, err };
      }
    },
  );

  const successes: PreconDeckBatch[] = [];
  const skips: SkipDetail[] = [];
  let failedFetches = 0;
  for (const r of results) {
    if (r.ok) {
      successes.push(r.batch);
    } else if ("skipped" in r) {
      skips.push(r.skipped);
    } else {
      failedFetches += 1;
      logWarn(
        { source: "precon.steps", runId, deckCode: r.code, fileName: r.fileName },
        "mtgjson deck fetch failed",
        r.err,
      );
    }
  }

  logSkipSummary(runId, skips);
  logUnknownTypes(runId, successes);

  const batches: PreconDeckBatch[][] = [];
  for (let i = 0; i < successes.length; i += BATCH) {
    batches.push(successes.slice(i, i + BATCH));
  }
  await runWithConcurrency(
    batches.map((items, index) => ({ items, index })),
    STAGE_WRITE_CONCURRENCY,
    ({ items, index }) => storage.writeBatch(runId, index, items),
  );
  return {
    totalBatches: batches.length,
    failedFetches,
    skippedNonPlayable: skips.length,
  };
}

// Per-run audit. Logs each skipped deck individually so anything that should
// have been kept can be fished out of logs by name, and emits a grouped summary
// for at-a-glance review of which types are getting filtered.
function logSkipSummary(runId: string, skips: SkipDetail[]): void {
  if (skips.length === 0) return;

  for (const s of skips) {
    logInfo(
      {
        source: "precon.steps",
        runId,
        deckCode: s.code,
        deckName: s.name,
        deckType: s.type,
        reason: s.rejection.reason,
        cardCount: s.rejection.cardCount,
      },
      "precon skipped",
    );
  }

  const byTypeAndReason = new Map<string, number>();
  for (const s of skips) {
    const key = `${s.rejection.reason}:${s.type}`;
    byTypeAndReason.set(key, (byTypeAndReason.get(key) ?? 0) + 1);
  }
  const grouped = Array.from(byTypeAndReason, ([key, count]) => {
    const [reason, ...typeParts] = key.split(":");
    return { reason, type: typeParts.join(":"), count };
  }).sort((a, b) => b.count - a.count);

  logInfo(
    { source: "precon.steps", runId, totalSkipped: skips.length, grouped },
    "precon skip summary",
  );
}

// Surface mtgjson `type` strings we've never seen before (not in TYPE_MAP and
// not in the denylist). These got ingested under CASUAL — if a wave of new
// product type X appears, that's a signal to either map it to a real Format
// or add it to the denylist.
type UnknownTypeSink = { type: string; sampleName: string; sampleCode: string };
function logUnknownTypes(runId: string, accepted: PreconDeckBatch[]): void {
  const seen = new Map<string, UnknownTypeSink>();
  for (const b of accepted) {
    if (mapMtgjsonTypeToFormat(b.type) !== Format.CASUAL) continue;
    /* c8 ignore next -- dedup guard; only fires on a duplicate unmapped type, which integration tests don't exercise. */
    if (seen.has(b.type)) continue;
    seen.set(b.type, { type: b.type, sampleName: b.name, sampleCode: b.code });
  }
  if (seen.size === 0) return;
  logInfo(
    {
      source: "precon.steps",
      runId,
      unknownTypes: Array.from(seen.values()),
    },
    "precon accepted with unmapped type (defaulted to CASUAL)",
  );
}

// MTGJSON `releaseDate` is "YYYY-MM-DD". Parse as midnight UTC; the column
// is `DATE` so the time component is dropped on write. Bad strings → null.
function parseReleaseDate(raw: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const d = new Date(`${raw}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

async function recordFailure(input: {
  externalId: string;
  reason: string;
  details: Prisma.InputJsonValue;
}): Promise<void> {
  await prisma.ingestDeckFailure.upsert({
    where: {
      source_externalId: {
        source: MTGJSON_ORIGIN,
        externalId: input.externalId,
      },
    },
    create: {
      source: MTGJSON_ORIGIN,
      externalId: input.externalId,
      reason: input.reason,
      details: input.details,
      resolved: false,
    },
    update: {
      reason: input.reason,
      details: input.details,
      resolved: false,
    },
  });
}

async function markFailureResolved(externalId: string): Promise<void> {
  await prisma.ingestDeckFailure.updateMany({
    where: { source: MTGJSON_ORIGIN, externalId, resolved: false },
    data: { resolved: true },
  });
}

type PerDeckOutcome =
  | { kind: "unchanged" }
  | { kind: "inserted" }
  | { kind: "updated" }
  | { kind: "failed"; unmatched: number };

type ExistingPrecon = {
  id: string;
  externalId: string | null;
  name: string;
  externalVersion: string | null;
  releasedAt: Date | null;
};

type ExistingPrecons = {
  byFileName: Map<string, ExistingPrecon>;
  legacyByCodeAndName: Map<string, ExistingPrecon>;
};

function legacyKey(code: string, name: string): string {
  return JSON.stringify([code, name]);
}

async function loadExistingPrecons(
  decks: PreconDeckBatch[],
): Promise<ExistingPrecons> {
  const fileNames = new Set(decks.map((d) => d.fileName));
  const codes = new Set(decks.map((d) => d.code));
  const rows = await prisma.deck.findMany({
    where: {
      externalSource: MTGJSON_ORIGIN,
      externalId: { in: [...fileNames, ...codes] },
    },
    select: {
      id: true,
      externalId: true,
      name: true,
      externalVersion: true,
      releasedAt: true,
    },
  });
  const byFileName = new Map<string, ExistingPrecon>();
  const legacyByCodeAndName = new Map<string, ExistingPrecon>();
  for (const row of rows) {
    if (row.externalId === null) continue;
    if (fileNames.has(row.externalId)) {
      byFileName.set(row.externalId, row);
    } else {
      legacyByCodeAndName.set(legacyKey(row.externalId, row.name), row);
    }
  }
  return { byFileName, legacyByCodeAndName };
}

async function adoptLegacyPrecon(
  input: PreconDeckBatch,
  legacy: ExistingPrecon | undefined,
): Promise<ExistingPrecon | undefined> {
  if (!legacy) return undefined;
  const adopted = await prisma.deck.updateMany({
    where: {
      id: legacy.id,
      externalSource: MTGJSON_ORIGIN,
      externalId: input.code,
    },
    data: { externalId: input.fileName },
  });
  return adopted.count === 1 ? legacy : undefined;
}

async function upsertPreconDeck(
  input: PreconDeckBatch,
  known: ExistingPrecons,
): Promise<PerDeckOutcome> {
  const externalKey = {
    externalSource: MTGJSON_ORIGIN,
    externalId: input.fileName,
  };

  const releasedAt = parseReleaseDate(input.releaseDate);

  const existing =
    known.byFileName.get(input.fileName) ??
    (await adoptLegacyPrecon(
      input,
      known.legacyByCodeAndName.get(legacyKey(input.code, input.name)),
    ));

  if (existing && existing.externalVersion === input.contentHash) {
    // Lazy backfill for rows ingested before `releasedAt` existed.
    if (existing.releasedAt === null && releasedAt !== null) {
      await prisma.deck.update({
        where: { id: existing.id },
        data: { releasedAt },
      });
    }
    return { kind: "unchanged" };
  }

  const deck = await prisma.deck.upsert({
    where: { externalSource_externalId: externalKey },
    create: {
      userId: WOTC_USER_ID,
      name: input.name,
      format: mapMtgjsonTypeToFormat(input.type),
      visibility: Visibility.PRIVATE,
      ...externalKey,
      externalVersion: input.contentHash,
      releasedAt,
    },
    update: {
      name: input.name,
      format: mapMtgjsonTypeToFormat(input.type),
      externalVersion: input.contentHash,
      releasedAt,
    },
  });

  const result = await intakeDecklist({
    deckId: deck.id,
    userId: WOTC_USER_ID,
    text: input.decklistText,
    mode: "replace",
    applyOptions: { skipRevision: true, skipCacheInvalidation: true },
  });

  if (result.unmatchedNames.length > 0) {
    // Roll the externalVersion back so the next run retries this deck once
    // Scryfall catches up and the names resolve.
    await prisma.deck.update({
      where: { id: deck.id },
      data: { externalVersion: null },
    });
    await recordFailure({
      externalId: input.fileName,
      reason: "unmatched_cards",
      details: { unmatched: result.unmatchedNames },
    });
    return { kind: "failed", unmatched: result.unmatchedNames.length };
  }

  if (deck.visibility !== Visibility.PUBLIC) {
    await prisma.deck.update({
      where: { id: deck.id },
      data: { visibility: Visibility.PUBLIC },
    });
  }
  await markFailureResolved(input.fileName);
  return existing ? { kind: "updated" } : { kind: "inserted" };
}

// Per-batch progress entry written to the `progress` namespaced stream so
// ops (and the `/api/ingest/[runId]/progress` route) can read live precon
// state via `Run.getReadable({ namespace: "progress" })`. Mirrors the
// scryfall `ProgressEntry`. See
// `node_modules/workflow/docs/foundations/streaming.mdx` (lines 218–289) and
// `node_modules/workflow/docs/api-reference/workflow/get-writable.mdx`.
type PreconProgressEntry = {
  batchIndex: number;
  totalBatches: number;
  stats: PreconBatchStats;
  ts: string;
};

// Best-effort emit. If we're not in a live workflow context (unit tests,
// direct invocation) `getWritable()` throws — swallow it so progress
// telemetry never blocks ingestion.
async function emitPreconProgress(
  entry: Omit<PreconProgressEntry, "ts">,
): Promise<void> {
  let writer: WritableStreamDefaultWriter<PreconProgressEntry> | undefined;
  try {
    writer = getWritable<PreconProgressEntry>({
      namespace: "progress",
    }).getWriter();
  } catch (err) {
    logWarn(
      { source: "precon.steps", batchIndex: entry.batchIndex },
      "progress stream unavailable; continuing without emit",
      err,
    );
    return;
  }
  try {
    await writer.write({ ...entry, ts: new Date().toISOString() });
  } finally {
    writer.releaseLock();
  }
}

// `totalBatches` is optional so unit tests and any caller that doesn't track
// it can still call `upsertPreconBatch(runId, index)`. When omitted the
// progress entry reports `totalBatches: 0`, signalling "unknown".
export async function upsertPreconBatch(
  runId: string,
  index: number,
  totalBatches?: number,
): Promise<PreconBatchStats> {
  "use step";
  const storage = getBatchStorage<PreconDeckBatch>("precon");
  const decks = await storage.readBatch(runId, index);
  const stats = emptyPreconStats();

  const known = await loadExistingPrecons(decks);

  await runWithConcurrency(decks, DECK_CONCURRENCY, async (deck) => {
    try {
      const outcome = await upsertPreconDeck(deck, known);
      switch (outcome.kind) {
        case "inserted":
          stats.decksInserted += 1;
          break;
        case "updated":
          stats.decksUpdated += 1;
          break;
        case "unchanged":
          stats.decksUnchanged += 1;
          break;
        case "failed":
          stats.decksFailed += 1;
          stats.cardsUnmatched += outcome.unmatched;
          break;
      }
    } catch (err) {
      stats.decksFailed += 1;
      logWarn(
        {
          source: "precon.steps",
          runId,
          deckCode: deck.code,
          fileName: deck.fileName,
        },
        "precon upsert failed",
        err,
      );
      // Roll the externalVersion back so the next run retries this deck.
      // The deck row may already exist (upsert ran before intake threw);
      // without this, the next run sees a matching hash and skips.
      try {
        await prisma.deck.updateMany({
          where: {
            externalSource: MTGJSON_ORIGIN,
            externalId: deck.fileName,
          },
          data: { externalVersion: null },
        });
      } catch (rollbackErr) {
        logWarn(
          {
            source: "precon.steps",
            runId,
            deckCode: deck.code,
            fileName: deck.fileName,
          },
          "precon externalVersion rollback failed",
          rollbackErr,
        );
      }
      try {
        await recordFailure({
          externalId: deck.fileName,
          reason: "exception",
          details: {
            message: err instanceof Error ? err.message : String(err),
          },
        });
      } catch (recordErr) {
        logWarn(
          {
            source: "precon.steps",
            runId,
            deckCode: deck.code,
            fileName: deck.fileName,
          },
          "precon failure record write failed",
          recordErr,
        );
      }
    }
  });

  await emitPreconProgress({
    batchIndex: index,
    totalBatches: totalBatches ?? 0,
    stats,
  });
  return stats;
}

// `totalBatches` is retained but optional for backwards compatibility.
// The full fix for orphan blobs when `downloadAndStagePrecons` crashes
// mid-flight requires the storage backends (`lib/staging/{local,blob,s3}.ts`)
// to list-and-delete by `runId` prefix instead of trusting the caller's
// count — that's deferred to Phase 3 (see `docs/workflow-audit.md`,
// Dimension 2 / Dimension 4 deferred items). Until then, callers that have
// a non-zero `totalBatches` should still pass it so deterministic-key
// cleanup runs.
export async function cleanupPreconStaging(
  runId: string,
  totalBatches?: number,
): Promise<void> {
  "use step";
  const storage = getBatchStorage<PreconDeckBatch>("precon");
  await storage.cleanup(runId, totalBatches ?? 0);
}

export async function invalidateDeckDiscoveryCache(): Promise<void> {
  "use step";
  revalidateTag(publicDecksTag(), "max");
  revalidateTag(userDecksTag(WOTC_USER_ID), "max");
}

// Atomic checkpoint+invalidate. Mirrors `commitScryfallCheckpoint`. Doing
// these as separate steps risks the cache invalidate failing 3 retries
// after the checkpoint is already written — the next cron sees the manifest
// unchanged and skips, leaving the discovery caches stale until something
// else triggers a `revalidateTag`. Combining them into one step makes them
// transactional from the workflow's perspective: a failure rolls back the
// perceived progress, and replaying the step re-runs both safely
// (upsert + revalidate are idempotent).
//
// `writeCheckpoint` is still re-exported from `workflows/scryfall/steps`
// (and lives in `workflows/_shared/checkpoint`) for callers that want the
// raw primitive.
export async function commitPreconCheckpoint(
  source: string,
  version: string,
): Promise<void> {
  "use step";
  await prisma.ingestCheckpoint.upsert({
    where: { source },
    create: { source, updatedAt: version },
    update: { updatedAt: version },
  });
  revalidateTag(publicDecksTag(), "max");
  revalidateTag(userDecksTag(WOTC_USER_ID), "max");
}
