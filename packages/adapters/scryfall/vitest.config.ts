import { resolve } from "node:path";
import { defineProject } from "vitest/config";

const repoRoot = resolve(import.meta.dirname, "../../..");

export default defineProject({
  resolve: {
    alias: {
      "server-only": resolve(repoRoot, "test/stubs/server-only.ts"),
    },
  },
  test: {
    name: "adapter-scryfall",
    environment: "node",
    setupFiles: [resolve(repoRoot, "test/setup.ts")],
    include: ["src/**/*.test.ts"],
  },
});
