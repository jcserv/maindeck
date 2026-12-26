# Ingest Operations Runbook

Reference for the operator. Each section is terse by design — expand inline if you add findings.

Two ingest workflows run on cron from `apps/maindeck/vercel.json`:

| Path | Workflow | Schedule (UTC) |
|---|---|---|
| `/api/ingest` | `scryfallIngestWorkflow` | `0 10 * * *` (daily at 10:00) |
| `/api/ingest/precons` | `preconIngestWorkflow` | `0 11 * * *` (daily at 11:00) |

Both routes are guarded by `CRON_SECRET` (timing-safe Bearer compare in `apps/maindeck/app/api/ingest/_handler.ts`).

---

## 1. Cron success ≠ ingest success

The cron handler only awaits `start(workflow)` from `workflow/api`. `start()` enqueues a run and returns immediately with a `runId` — it does **not** wait for the workflow to finish. Vercel's cron dashboard therefore reports "succeeded" as soon as the enqueue returns, even if the actual ingest then fails or stalls.

To know whether an ingest itself succeeded, you must inspect the run separately. Three options:

1. Hit the status route (§4) — fast, JSON, suitable for external monitors.
2. `pnpm --filter maindeck exec workflow inspect runs --workflow scryfallIngestWorkflow --status failed` — CLI listing of failed runs.
3. `pnpm --filter maindeck exec workflow web` — open the visual dashboard, drill into the run, see step graph and errors.

See `apps/maindeck/node_modules/workflow/docs/api-reference/workflow-api/world/observability.mdx` for the underlying observability primitives the CLI / Web UI sit on top of.

---

## 2. Inspect a failed run

CLI flow:

```bash
# List recent failures for the Scryfall ingest
pnpm --filter maindeck exec workflow inspect runs --workflow scryfallIngestWorkflow --status failed --limit 10

# Open the visual UI on a specific run
pnpm --filter maindeck exec workflow web
# → navigate to the run by runId; the step graph shows where it failed
```

Things to check on a failed Scryfall run:

- `fetchBulkManifest` failure → Scryfall outage or DNS, retry later.
- `acquireIngestLock` returned `false` → another run still holds the lock; check for a stuck run via §4 and cancel it (`world.events.create(runId, { eventType: 'run_cancelled' })` per `apps/maindeck/node_modules/workflow/docs/api-reference/workflow-api/world/storage.mdx`).
- `upsertBatch` failure → likely Postgres pressure; cross-reference with `docs/ops/postgres-runbook.md` §1 (pool) and §10 (last ingest).

Things to check on a failed Precon run:

- `FatalError` thrown from the workflow → schema or upstream-feed format change. The error message in the run output points to the offending step.

---

## 3. Manually re-trigger a missed ingest

Both routes accept `POST` (and `GET`, for cron compatibility) with the cron bearer token:

```bash
# Scryfall ingest
curl -X POST -H "Authorization: Bearer $CRON_SECRET" \
  https://<deployment>/api/ingest

# Precon ingest
curl -X POST -H "Authorization: Bearer $CRON_SECRET" \
  https://<deployment>/api/ingest/precons
```

Response is `{ "runId": "<id>" }`. The run executes asynchronously — track it via §4 or `pnpm --filter maindeck exec workflow web`.

The Scryfall workflow will short-circuit (`skipped: true, reason: "manifest unchanged"`) if the Scryfall bulk manifest's `updatedAt` matches the stored `IngestCheckpoint`. This is expected on days Scryfall did not publish a new bulk export — see `docs/ops/postgres-runbook.md` §10 for the diagnostic.

The lock-skip path (`skipped: true, reason: "another ingest run holds the lock"`) means a previous run is still in flight. Inspect it via §2 before forcing another.

---

## 4. Status route

`GET /api/ingest/status` returns the latest 5 runs per ingest workflow and each workflow's committed checkpoint as JSON.
It returns metadata only (no input/output payloads).
It accepts `CRON_SECRET` or `INGEST_STATUS_SECRET` as the Bearer token.
`INGEST_STATUS_SECRET` is optional and read-only: no other route accepts it, so a holder cannot start an ingest or read a progress stream.

```bash
curl -H "Authorization: Bearer $CRON_SECRET" \
  https://<deployment>/api/ingest/status
```

Response shape:

```json
{
  "workflows": {
    "scryfallIngestWorkflow": [
      { "runId": "...", "status": "completed", "startedAt": "...", "completedAt": "..." }
    ],
    "preconIngestWorkflow": [
      { "runId": "...", "status": "running", "startedAt": "...", "completedAt": null }
    ]
  },
  "checkpoints": {
    "scryfallIngestWorkflow": { "version": "...", "committedAt": "..." },
    "preconIngestWorkflow": null
  }
}
```

`checkpoints` holds the `IngestCheckpoint` row for each workflow's source: `version` is the manifest version last ingested, and `committedAt` is when that ingest committed.
It is `null` when no ingest has ever committed.
A run that skips (`manifest unchanged`, lock held, Scryfall too stale) reports `completed` but does not move `committedAt`.

`status` is one of `pending`, `running`, `completed`, `failed`, `cancelled` (per `WorkflowRunStatusSchema` in `@workflow/world`).

**Monitor:** the `ingest-monitor` job in `.github/workflows/scheduled.yml` polls this route daily at 12:00 UTC against `https://monitor.maindeck.xyz`.
That host is a DNS-only record for the same Vercel project, because Cloudflare's Bot Fight Mode answers GitHub's request with a 403 on `maindeck.xyz`.
It judges each workflow by its checkpoint, not by its newest run, and fails when:

- no checkpoint exists,
- a run failed after the checkpoint was last committed, or
- the checkpoint was committed more than `MAX_AGE_DAYS` (8) ago.

After a failure it stays red until an ingest commits a checkpoint.
A retry that is still pending or running, or that skips on the lock, does not turn it green.
The age check covers a cron that stopped firing, a run stuck in `running`, and repeated skips.
It assumes each upstream manifest changes at least once between weekly cron runs, so a healthy week always commits.
It needs `INGEST_STATUS_SECRET` set to the same value in the Vercel production environment and as a repository secret.
Do not give it `CRON_SECRET`.
Re-run it on demand with `gh workflow run scheduled.yml -f target=ingest-monitor`.

GitHub sends the failure notification for a scheduled workflow to one user: whoever created the workflow, or whoever last edited its cron syntax, or whoever last re-enabled it after it was disabled.
That user only receives it if their Actions notification settings allow it.
Identify that user, and have them enable failed-workflow notifications under GitHub Settings, Notifications, Actions.
A failure reaches nobody else unless they watch the Actions tab.

The route lives at `apps/maindeck/app/api/ingest/status/route.ts` and uses `getWorld().runs.list({ resolveData: 'none', sortOrder: 'desc' })` — see `apps/maindeck/node_modules/workflow/docs/api-reference/workflow-api/world/storage.mdx` for the underlying storage interface.

---

## 5. Per-batch progress stream

`GET /api/ingest/<runId>/progress` streams namespaced (`progress`) chunks emitted by `upsertBatch` while a Scryfall ingest is running. Useful for watching a long ingest from a terminal:

```bash
curl -N -H "Authorization: Bearer $CRON_SECRET" \
  https://<deployment>/api/ingest/<runId>/progress
```

The route lives at `apps/maindeck/app/api/ingest/[runId]/progress/route.ts` and uses `getRun(runId).getReadable({ namespace: 'progress' })` — see `apps/maindeck/node_modules/workflow/docs/foundations/streaming.mdx` (lines 218–289) for the namespaced-stream contract.

The chunk shape is owned by the workflow; check `apps/maindeck/workflows/scryfall/steps.ts` for the current `ProgressEntry` definition.

---

## 6. First run after the JP-collector-printings deploy (one-time `printingsUpdated` spike)

The commit that added curated Japanese collector printings (`feat(scryfall): ingest curated
Japanese collector printings`) folded `lang` and `printedName` into the printing **version**
hash (`packages/lib/src/scryfall/map.ts`). Every printing row stored before that deploy carries a hash that
predates those two fields, so the **first** post-deploy Scryfall bulk run sees every printing
as `toUpdate` and rewrites the entire `printing` table once.

Expected on that first run only:

- `printingsUpdated` ≈ the full printing count (not the usual near-zero delta).
- Elevated step duration and Postgres WAL volume for `upsertBatch` (one large rewrite).

This is **bounded and expected** — not a regression. Subsequent runs return to the normal
near-zero `printingsUpdated`. If the spike repeats on a later run, that *is* anomalous: check
that the version hash is stable (no per-run nondeterminism in `hashObject(base)`).

---

## 7. Related runbooks

- `docs/ops/postgres-runbook.md` — Postgres pressure during/after ingest, autovacuum tuning on `card`/`printing`, and §10 specifically for "ingest hasn't run lately" diagnostics.
