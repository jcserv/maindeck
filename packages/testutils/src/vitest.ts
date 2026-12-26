import { resolve } from "node:path";
import { defineProject, mergeConfig } from "vitest/config";

export const serverOnlyAlias = {
  "server-only": resolve(import.meta.dirname, "stubs/server-only.ts"),
};

export const packageProject = defineProject({
  test: { environment: "node", include: ["src/**/*.test.ts"] },
});

export const serverProject = defineProject({
  resolve: { alias: serverOnlyAlias },
  test: {
    environment: "node",
    setupFiles: [resolve(import.meta.dirname, "setup.ts")],
  },
});

export const serverPackageProject = mergeConfig(serverProject, packageProject);
