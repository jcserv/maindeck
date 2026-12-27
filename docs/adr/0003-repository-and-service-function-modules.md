# Repositories and services are function modules per domain, not classes

Database access in `packages/lib` is split into four layers, each a set of plain function modules inside a domain directory.

| Layer | File | Holds | Rule |
|---|---|---|---|
| Cached reads | `packages/lib/src/<domain>/*queries.ts` | `'use cache'` + `cacheTag` functions | RSC reads only |
| Repository | `packages/lib/src/<domain>/repo.ts`, or several `*-repo.ts` when one file grows too large | uncached reads and writes | each function takes an optional trailing `DbClient` so the caller controls the transaction |
| Service | `packages/lib/src/<domain>/service.ts`, `*-service.ts`, or an existing use-case module such as `packages/lib/src/deck/mutation/` | use cases: access checks on loaded rows, repository calls inside one transaction, revision recording | no direct Prisma calls |
| Server Action | `apps/maindeck/app/_actions/**` | input parsing, session and ownership gates, one service or repository call, `updateTag` / `revalidateTag` | no Prisma calls |

This refines [ADR 0001](0001-card-deck-reads-three-styles.md) and does not reverse it.
A class-based `CardRepo` / `DeckRepo` stays rejected for the reasons given there: `'use cache'` must wrap bare functions, and mutation and auth reads must bypass the cache to observe just-committed writes.
Function modules split by file answer both concerns.
A cached read is a function in `*queries.ts`, an uncached read is a function in a repository module, and the file name says which one a caller gets.
The repository does not mirror every cached query.
A repository function exists only when a mutation, an auth gate, a workflow step, or a page needs the uncached read or the write.

`packages/lib/src/db/repo.ts` exports `DbClient` (the Prisma transaction client type) and `withTransaction`.
A service opens a transaction with `withTransaction` and passes `tx` to every repository function that must run inside it.
A repository function called without a client runs on the shared Prisma client.
Shape drift between cached and uncached reads is prevented by shared Prisma `select` / `include` fragments such as `IMAGE_PRINTING_FRAGMENT` in `packages/lib/src/card/image.ts`, not by routing both through one module.

`packages/db` stays schema, migrations, and the client.
Queries live next to the domain logic that gives them meaning, so they stay in `packages/lib`.

A use case made of a single repository call does not need a service wrapper.
A Server Action, a page, a route handler, or a workflow step may call a repository function directly in that case.
A use case with more than one step, a transaction, or a rule about the loaded rows belongs in a service.

## Enforcement

`eslint.config.mjs` bans runtime imports of `@maindeck/db` in `apps/maindeck` and in `packages/lib/src` through `@typescript-eslint/no-restricted-imports` with `allowTypeImports`.
Type-only imports, and imports of generated enums and types from `@maindeck/db/generated/prisma/*`, are allowed anywhere.
The exemptions are `*queries.ts` and repository modules in `packages/lib/src`, test files, and four named modules:

- `packages/lib/src/auth/server.ts` hands the Prisma client to the Better Auth adapter.
- `packages/lib/src/search/card-search.ts`, `packages/lib/src/deck/manabase/candidates.ts`, and `packages/lib/src/user/feed.ts` are cached-read modules that predate the `*queries.ts` naming and were not renamed.

The `packages/lib/src` exemptions are the entries marked `importsPrismaClient` in the shared shell lists in `eslint.config.mjs`, described in [ADR 0004](0004-deck-slices-and-pure-core.md).

`apps/cdc` does not use the Prisma client and is outside the rule.

## Known gaps

Some non-query modules in `packages/lib/src` import `next/*`: `auth/deck-access.ts`, `auth/session.ts`, `deck/cache-tags.ts`, `deck/compare/external-fetch.ts`, `deck/external/archidekt.ts`, `deck/external/moxfield.ts`, and `search/commander-suggestions.ts`.
They predate this decision and were left as they are.
New service modules do not import `next/*`; `notFound()`, `redirect()`, and tag invalidation stay in the Server Action.

## Revisit

Revisit if repository modules start to mirror `*queries.ts` function for function, or if a second application needs these queries without the domain logic around them.
