import { serverOnlyAlias, setupFile } from "@maindeck/testutils/vitest";
import { defineProject } from "vitest/config";

export default defineProject({
  resolve: {
    alias: serverOnlyAlias,
  },
  test: {
    name: "adapter-scryfall",
    environment: "node",
    setupFiles: [setupFile],
    include: ["src/**/*.test.ts"],
  },
});
