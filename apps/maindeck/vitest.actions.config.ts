import { resolve } from "node:path";
import { resolveTestDatabaseUrl } from "@maindeck/testutils/test-database";
import { postgresGlobalSetup, serverProject } from "@maindeck/testutils/vitest";
import { defineProject, mergeConfig } from "vitest/config";

export default mergeConfig(
  serverProject,
  defineProject({
    resolve: { alias: { "@": resolve(import.meta.dirname, "./") } },
    test: {
      name: "actions-integration",
      include: ["app/**/*.integration.test.ts"],
      globalSetup: [postgresGlobalSetup],
      setupFiles: [
        resolve(
          import.meta.dirname,
          "../../packages/lib/src/__tests__/integration/setup.ts",
        ),
        resolve(
          import.meta.dirname,
          "app/_actions/__tests__/integration/setup.ts",
        ),
      ],
      env: { DATABASE_URL: resolveTestDatabaseUrl(), VERCEL: "" },
      fileParallelism: false,
      isolate: false,
      sequence: { groupOrder: 2 },
    },
  }),
);
