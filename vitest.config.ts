import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      "packages/*/vitest.config.ts",
      "packages/clients/*/vitest.config.ts",
      "apps/cdc/vitest.config.ts",
      "apps/maindeck/vitest.server.config.ts",
      "apps/maindeck/vitest.client.config.ts",
    ],
    coverage: {
      provider: "v8",
      reporter: ["text", "html"],
      // Denylist model: new source files default into coverage. Anything we've
      // decided not to unit-test must be added to `exclude` with a reason.
      include: [
        "apps/maindeck/app/**/*.ts",
        "apps/maindeck/app/**/*.tsx",
        "apps/maindeck/workflows/**/*.ts",
        "apps/maindeck/components/**/*.ts",
        "apps/maindeck/components/**/*.tsx",
        "apps/cdc/src/**/*.ts",
        "packages/*/src/**/*.ts",
        "packages/clients/*/src/**/*.ts",
      ],
      exclude: [
        // Generated code (Prisma client, etc.)
        "packages/db/src/generated/**",

        // Test infrastructure
        "**/__tests__/**",
        "**/*.test.ts",
        "**/*.test.tsx",
        "packages/testutils/src/**",

        // Pure type files — declarations only, no runtime code.
        "packages/clients/scryfall/src/types.ts",
        "packages/lib/src/staging/types.ts",
        "packages/lib/src/card/printing-types.ts",
        "packages/lib/src/card/types-meta.ts",
        "packages/lib/src/deck/io/adapters/types.ts",
        "packages/lib/src/deck/mutation/types.ts",
        "apps/maindeck/app/_components/builder/card-browser/browser-state.ts",

        // Next.js route shells — pages/layouts/error boundaries are exercised
        // via integration/E2E, not unit coverage. The og-image route is a thin
        // wrapper around `buildDeckOgImageData`, which is unit-tested.
        "apps/maindeck/app/**/page.tsx",
        "apps/maindeck/app/**/layout.tsx",
        "apps/maindeck/app/**/loading.tsx",
        "apps/maindeck/app/**/error.tsx",
        "apps/maindeck/app/**/opengraph-image.tsx",
        "apps/maindeck/app/global-error.tsx",

        // UI primitives — shadcn/ui copies, no behavior to unit-test.
        "apps/maindeck/components/ui/**",

        // React components — no per-component unit-coverage strategy yet.
        // Tests that exist run for behavior validation but don't gate coverage.
        "apps/maindeck/app/_components/**/*.tsx",

        // API route handlers — thin Next.js shims around packages/lib code.
        "apps/maindeck/app/api/**/route.ts",
        "apps/maindeck/app/api/ingest/_handler.ts",

        // Infrastructure singletons / framework wiring — no behavior to test.
        "packages/db/src/db.ts",
        "packages/utils/src/telemetry.ts",
        "packages/clients/resend/src/mailer.ts",
        "packages/lib/src/auth/auth.ts",
        "packages/clients/better-auth/src/**",
        "packages/clients/redis/src/**",
        "packages/utils/src/request.ts",

        // Repository modules: single Prisma calls with no branching, exercised
        // through the service and action tests that assert their arguments.
        "packages/lib/src/**/repo.ts",
        "packages/lib/src/**/*-repo.ts",

        // Constants-only modules.
        "packages/lib/src/deck/constants.ts",
        "packages/lib/src/deck/legality/constants.ts",
        "packages/lib/src/deck/io/adapters/_shared.ts",

        // Workflow orchestration shells — only `steps.ts` carries logic worth
        // unit-testing; the workflow body is covered by integration tests.
        "apps/maindeck/workflows/_shared/**",
        "apps/maindeck/workflows/precon/ingest.ts",
        "apps/maindeck/workflows/scryfall/ingest.ts",

        // Re-export barrels — no executable lines; implementations are tested via their source files.
        "packages/lib/src/deck/mutation/index.ts",

        // Playtest React components — no per-component unit-coverage strategy (same as app/_components).
        // Use ** to avoid glob misinterpretation of (ui) and [id] in the path.
        "apps/maindeck/app/**/play/_components/**/*.tsx",
        "apps/maindeck/app/**/play/playtest-client.tsx",
        "apps/maindeck/app/**/play/playtest-loader.tsx",

        // TODO: write tests and remove from this list. No coverage today.

        // TODO: tests exist but don't meet the 100/99 threshold. Tighten
        // tests and remove from this list (blocks the denylist from
        // ratcheting these up to the project bar).
      ],
      thresholds: {
        lines: 100,
        statements: 99,
        functions: 100,
        branches: 99,
      },
    },
  },
});
