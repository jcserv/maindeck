import { resolve } from "node:path";
import { defineProject, mergeConfig } from "vitest/config";

const serverOnlyAlias = {
  "server-only": resolve(import.meta.dirname, "stubs/server-only.ts"),
};

export const postgresGlobalSetup = resolve(
  import.meta.dirname,
  "postgres-global-setup.ts",
);

export const packageProject = defineProject({
  test: {
    environment: "node",
    pool: "threads",
    include: ["src/**/*.test.ts"],
  },
});

export const serverProject = defineProject({
  resolve: { alias: serverOnlyAlias },
  test: {
    environment: "node",
    pool: "threads",
    setupFiles: [resolve(import.meta.dirname, "setup.ts")],
  },
});

export const clientProject = defineProject({
  resolve: { alias: serverOnlyAlias },
  test: {
    environment: "jsdom",
    pool: "threads",
    isolate: false,
    setupFiles: [resolve(import.meta.dirname, "setup.client.ts")],
  },
});

export const serverPackageProject = mergeConfig(serverProject, packageProject);
