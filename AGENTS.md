<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `apps/maindeck/node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

## Conventions

- **Always import the wrapper `<Link>` from `apps/maindeck/app/_components/link.tsx`. Never import `next/link` directly outside that file.** The wrapper handles `onMouseDown` navigation, hover prefetch, and per-route image manifest warmup. Bypassing it loses the perf wins.
- **Suspense fallbacks must reserve layout space** with explicit pixel heights (e.g. `h-[20px]`). Streaming content into a zero-height fallback causes CLS.
- **Mutations are Server Actions, not API routes.** Use `updateTag` for same-request invalidation, `revalidateTag` for background.
- **Cache Components is enabled.** Don't use `export const revalidate`, `export const dynamic`, or `unstable_cache` — use `'use cache'` + `cacheLife()` + `cacheTag()` instead. See `apps/maindeck/node_modules/next/dist/docs/01-app/03-api-reference/05-config/01-next-config-js/cacheComponents.md`.
- **The card browser (`apps/maindeck/app/_components/builder/card-browser/`) has pluggable data sources** selected via `source-picker.tsx` (`scryfall` = local DB browse; `edhrec` = commander suggestions). Each source feeds the shared `BrowserState` from its own hook, but every result is a `CardSearchResult` so the add-to-deck flow is source-agnostic. External sources must be fetched server-side behind a rate-limited route with a timeout (see `packages/clients/edhrec`, `packages/lib/src/search/commander-suggestions.ts`, and `apps/maindeck/app/api/cards/edhrec/route.ts`) and map names→cards via `findCardsByNames` — never block the UI on the upstream call.
- **External service clients live in `packages/clients/<name>`** (`@maindeck/client-<name>`), one package per service.
  A client package may depend on `@maindeck/utils` and `@maindeck/otel`, and no other workspace package.
  The one exception is `@maindeck/testutils`, as a dev dependency for its vitest config.
  Domain logic, caching, and database access belong in `packages/lib`.
- **Database access is layered as function modules per domain in `packages/lib`.**
  Cached reads live in `*queries.ts`, uncached reads and writes live in repository modules (`repo.ts` or `*-repo.ts`), and use cases live in service modules (`service.ts`, `*-service.ts`, `deck/mutation/`).
  Only `*queries.ts` and repository modules may import the Prisma client at runtime, and ESLint enforces it; type-only imports are fine anywhere.
  Server Actions parse input, call a service or repository function, and invalidate tags.
  See `docs/adr/0003-repository-and-service-function-modules.md`.
- **Deck modules live in slices, and core modules in `packages/lib/src` stay free of IO.**
  A slice is a directory under `packages/lib/src/deck/` named for a domain concept (`category/`, `revision/`, `legality/`), and role filenames such as `repo.ts` and `service.ts` keep their meaning inside it.
  A module is shell (may perform IO) when its path matches the role globs or the named list in `eslint.config.mjs`; every other non-test module is core.
  Core modules may not import the Prisma client, `next/*`, `server-only`, `@maindeck/client-*`, or a shell module at runtime, and ESLint enforces it; use `import type` for types.
  See `docs/adr/0004-deck-slices-and-pure-core.md`.
- **No barrel files and no re-exports.**
  Import each name from the module that defines it.
  A module must not export a name it imported, whether through `export * from`, `export { x } from`, or an import followed by `export { x }`.
  ESLint enforces it with `no-restricted-syntax` in `eslint.config.mjs`, which bans `export *` and every export specifier list (`export { x }`), so export each name at its declaration.
  The shadcn files in `apps/maindeck/components/ui/` may list their own names in `export { x }`; there only `export * from` and `export { x } from` are banned.
  A file named `index.ts` is allowed only when it holds its own code, and importers write the `/index` suffix explicitly.
- **Package names map to directories.** `@maindeck/lib/*` is `packages/lib/src/*`, `@maindeck/db` is `packages/db`, `@maindeck/utils/*` is `packages/utils/src/*`, `@maindeck/otel/*` is `packages/otel/src/*`, and `@/*` works only inside `apps/maindeck`.

## Agent skills

### Issue tracker

Issues live as markdown files under `.scratch/<feature-slug>/`. See `docs/agents/issue-tracker.md`.

### Triage labels

Five canonical roles (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`) — defaults, no remap. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `CONTEXT.md` + `docs/adr/` at the repo root. See `docs/agents/domain.md`.
