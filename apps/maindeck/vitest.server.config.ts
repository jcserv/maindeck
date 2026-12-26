import { resolve } from "node:path";
import { serverOnlyAlias, setupFile } from "@maindeck/testutils/vitest";
import { defineProject } from "vitest/config";

export default defineProject({
  resolve: {
    alias: {
      "@": resolve(__dirname, "./"),
      ...serverOnlyAlias,
    },
  },
  test: {
    name: "maindeck-server",
    environment: "node",
    setupFiles: [setupFile],
    include: ["app/**/*.test.ts", "workflows/**/*.test.ts"],
    exclude: ["node_modules/**", "**/*.integration.test.ts"],
  },
});
