import { resolve } from "node:path";
import { resolveTestDatabaseUrl } from "@maindeck/testutils/test-database";
import { postgresGlobalSetup, serverProject } from "@maindeck/testutils/vitest";
import { defineConfig, mergeConfig } from "vitest/config";
import { workflow } from "@workflow/vitest";

// Inlining `@workflow/vitest` makes its dynamic import of the step bundle go
// through Vite. Native Node cannot load the workspace TypeScript that the
// bundle imports, and `vi.mock()` only reaches modules that Vite loads.
export default mergeConfig(
  serverProject,
  defineConfig({
    plugins: [workflow()],
    resolve: { alias: { "@": resolve(__dirname, "./") } },
    test: {
      name: "integration",
      pool: "forks",
      include: ["workflows/**/*.integration.test.ts"],
      globalSetup: [postgresGlobalSetup],
      setupFiles: [
        resolve(__dirname, "workflows/__tests__/integration/setup.ts"),
      ],
      env: {
        DATABASE_URL: resolveTestDatabaseUrl(),
        STAGING_DRIVER: "local",
        VERCEL: "",
      },
      server: { deps: { inline: [/@workflow\/vitest/] } },
      fileParallelism: false,
      testTimeout: 60_000,
      hookTimeout: 60_000,
    },
  }),
);
