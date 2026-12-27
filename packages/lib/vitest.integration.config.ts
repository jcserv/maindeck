import { resolve } from "node:path";
import { resolveTestDatabaseUrl } from "@maindeck/testutils/test-database";
import { postgresGlobalSetup, serverProject } from "@maindeck/testutils/vitest";
import { defineProject, mergeConfig } from "vitest/config";

export default mergeConfig(
  serverProject,
  defineProject({
    test: {
      name: "lib-integration",
      include: ["src/**/*.integration.test.ts"],
      globalSetup: [postgresGlobalSetup],
      setupFiles: [
        resolve(import.meta.dirname, "src/__tests__/integration/setup.ts"),
      ],
      env: { DATABASE_URL: resolveTestDatabaseUrl(), VERCEL: "" },
      fileParallelism: false,
      isolate: false,
      sequence: { groupOrder: 1 },
    },
  }),
);
