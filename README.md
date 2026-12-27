# maindeck 🃏

A fast, no-nonsense Magic: The Gathering deckbuilder. No ads, no feature sprawl, no pay-gates — just the tools you need to brew.

## features 🚀

1. drag-and-drop deck building across mainboard, sideboard, considering, commander, and companion zones
2. format legality + Commander bracket detection
3. deck stats — mana curve, color breakdown, type distribution, opening-hand simulator, filterable by card type
4. printing picker with per-set prices (USD/EUR, foil variants) — plus bulk reselection (cheapest, most expensive, no Universes Beyond)
5. import/export — plaintext, Arena, JSON (maindeck format)
6. public deck exploration with forking
7. visibility-aware deck comparison — diff two decks' cards (added/removed/shared) and stats (mana curve, colors, types, average MV, lands)
   > card data is synced from [Scryfall](https://scryfall.com) via a Vercel Workflow; staging goes through Vercel Blob so ingestion doesn't thrash the live DB

## screenshots 📸

|                                                  |                                                          |
| ------------------------------------------------ | -------------------------------------------------------- |
| ![Home](./docs/home.png)<br />_home_             | ![Search](./docs/search.png)<br />_card search_          |
| ![Editor](./docs/editor.png)<br />_deck editor_  | ![Card view](./docs/card-view.png)<br />_card detail_    |

## stack ⚙️

<img src="./docs/ARCHITECTURE.png" alt="Maindeck architecture diagram" width="600" />

- **framework**: [Next.js 16](https://nextjs.org) (App Router, Cache Components) + React 19
- **db**: Postgres + [Prisma 7](https://www.prisma.io) on Railway
- **auth**: [better-auth](https://www.better-auth.com)
- **email**: [Resend](https://resend.com)
- **ingestion**: [Vercel Workflow](https://vercel.com/docs/workflow) + [Vercel Blob](https://vercel.com/docs/vercel-blob)/S3-compatible storage/local filesystem
- **ui**: Tailwind 4 + Base UI + shadcn, [mana-font](https://mana.andrewgioia.com) for MTG symbols

## getting started ✅

### 1. env

Copy `.env.example` to `.env` and fill in at minimum:

- `DATABASE_URL`, `BETTER_AUTH_SECRET`, `CRON_SECRET`
- `RESEND_API_KEY`, `EMAIL_FROM`
- `BLOB_READ_WRITE_TOKEN` (only if `STAGING_DRIVER=blob`)

The app loads this root `.env` from `apps/maindeck/next.config.ts`.
Restart `pnpm dev` after editing it, because the dev server only watches env files inside `apps/maindeck`.

### 2. services + deps

```bash
pnpm install            # installs deps; postinstall runs `prisma generate`
pnpm db:up              # postgres via docker compose
pnpm db:migrate         # apply migrations
```

### 3. run it

```bash
pnpm dev                # next.js on :3000
pnpm wf:dev             # (separate terminal) vercel workflow dev server
curl -X POST -H "Authorization: Bearer $CRON_SECRET" http://localhost:3000/api/ingest # ingest data from scryfall
```

## workspace layout 🗂️

This is a pnpm workspace.
Packages ship TypeScript source, so there is no build step between them.

| path | package | contents |
| ---- | ------- | -------- |
| `apps/maindeck` | `maindeck` | the Next.js app, including the ingest workflows |
| `apps/cdc` | `@maindeck/cdc` | change data capture from Postgres to Iceberg ([readme](./apps/cdc/README.md)) |
| `packages/lib` | `@maindeck/lib` | core domain: cards, decks, formats, search, ingestion |
| `packages/db` | `@maindeck/db` | Prisma schema, migrations, and client |
| `packages/utils` | `@maindeck/utils` | env, HTTP, and other shared helpers |
| `packages/otel` | `@maindeck/otel` | structured logger, OTLP configuration, and span helpers |
| `packages/clients/*` | `@maindeck/client-*` | one client per external service |
| `dbt` | none | dbt models over the CDC change logs |

Run scripts from the repo root.
To run a script or add a dependency in one package, use a filter:

```bash
pnpm --filter @maindeck/lib test
pnpm --filter maindeck add <package>
```

## scripts 🧪

```bash
pnpm test               # vitest per package, cached by turbo
pnpm lint               # eslint, whole repo, cached by turbo
pnpm typecheck          # tsc --noEmit per package, cached by turbo
pnpm db:studio          # prisma studio
pnpm analyze            # bundle analyzer
```
