# Deck modules live in slices, and lint keeps the core free of IO

Modules in `packages/lib/src/deck/` are grouped into directories named for the domain concept they serve.
Every non-test module in `packages/lib/src` is either core (no IO dependency) or shell (allowed to perform IO), and its path alone decides which.
Lint fails when a core module depends on the shell at runtime.

This builds on [ADR 0003](0003-repository-and-service-function-modules.md) and does not change its layers.
ADR 0003 restricts who may import the Prisma client.
This ADR adds the wider rule that domain logic such as `packages/lib/src/deck/legality/` and `packages/lib/src/deck/compare/comparison.ts` stays free of `next/*`, `server-only`, client packages, and service imports.

## Slices

A slice is a subdirectory of `packages/lib/src/deck/` named for a `CONTEXT.md` term or an existing deck feature, holding two or more modules.
The slices are `card/`, `category/`, `collaboration/`, `compare/`, `engagement/`, `external/`, `io/`, `legality/`, `manabase/`, `mutation/`, `package/`, `revision/`, and `seo/`.
`seo/` is not a `CONTEXT.md` term; it groups `metadata.ts` and `og-image-data.ts`.

- Role filenames keep their ADR 0003 meaning inside a slice: `category/repo.ts` is a repository module and `category/service.ts` is a service module.
- The directory carries the concept, so filenames do not repeat it: `category/repo.ts`, not `category/category-repo.ts`.
- A slice's tests live in its own `__tests__/` directory.
- A module stays at the top level of `deck/` when it describes the **Deck** itself, such as `repo.ts`, `queries.ts`, and `zone-view.ts`, or when it has no second module to form a slice with, such as `shuffle.ts` and `price.ts`.

`@maindeck/lib/*` maps to `packages/lib/src/*`, so moving a module changes its public import path.
Update the importers in the same change and leave no re-export at the old path.

## Core and shell

A module is shell when its path matches a role glob (`*queries.ts`, `repo.ts`, `*-repo.ts`, `service.ts`, `*-service.ts`) or an entry in the named list in `eslint.config.mjs`.
Every other non-test module in `packages/lib/src` is core.

A core module has no runtime import of:

- the Prisma client (`@maindeck/db` or `@maindeck/db/db`)
- `next/*`
- `server-only`
- a client package (`@maindeck/client-*`)
- any shell module

Type-only imports are allowed, as in ADR 0003, and so are runtime imports of generated enums from `@maindeck/db/generated/prisma/*`.
Core means "no IO dependency", not referential transparency: `packages/lib/src/deck/shuffle.ts` is core and uses `Math.random` by default.

## Enforcement

The `boundaries/dependencies` rule from `eslint-plugin-boundaries` runs on every core module in `packages/lib/src`.
It resolves each import to a file and classifies that file by path, not by specifier.
`./service`, `../category/service`, and `@maindeck/lib/deck/category/service` are therefore all caught when they land on the same shell module.
Re-exports and dynamic `import()` calls are checked too.

`eslint.config.mjs` is the single place shell is declared, in two lists: `libShellRoles` holds the role globs and `libShellNamed` holds the remaining paths.
The ADR 0003 Prisma rule derives its `packages/lib/src` exemptions from the same lists, using the entries marked `importsPrismaClient`.
Being shell does not grant access to the Prisma client: a service module is shell and is still barred from importing it.

Fix a violation in one of two ways:

- Move the offending import into a shell module and pass the result to the core module.
- Add the module to `libShellNamed` if performing IO is its job.

Do not silence the rule with an inline `eslint-disable`.

## Why not full hexagonal architecture

Ports in front of the database and domain types separate from the Prisma types were considered and rejected.
`'use cache'` must wrap bare functions ([ADR 0001](0001-card-deck-reads-three-styles.md)), there is one database, and a port with one implementation is indirection without benefit.
An import rule keeps domain logic free of IO without that extra layer.

## Known limits

- The rule reports `import { type X } from "<shell module>"` as a runtime import.
  Core modules must write `import type { X }`.
- Node built-ins such as `node:fs` are not banned, so the rule cannot detect a module that performs file IO on its own.
  `packages/lib/src/staging/local.ts` reads and writes files and is listed in `libShellNamed` by hand for that reason.
- `packages/lib/src/deck/external/url.ts` performs no IO.
  It is shell only because it imports the deck-id parsers from the Archidekt and Moxfield client packages at runtime.
- The modules listed under "Known gaps" in ADR 0003 still import `next/*`.
  They are classified as shell and left as they are.
- Some named shell modules also contain pure helpers, such as the tag builders in `packages/lib/src/deck/cache-tags.ts` and the edit-distance matching in `packages/lib/src/deck/io/card-resolver.ts`.
  Core modules cannot import these until they are extracted into a core module.

## Revisit

Revisit if `libShellNamed` keeps growing, which would mean paths no longer signal which modules perform IO, or if a second implementation of the database or another dependency makes a port worth its cost.
