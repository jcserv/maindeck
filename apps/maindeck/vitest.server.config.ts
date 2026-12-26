import { resolve } from "node:path";
import { defineProject } from "vitest/config";

export default defineProject({
  resolve: {
    alias: {
      "@": resolve(__dirname, "./"),
      "server-only": resolve(__dirname, "../../test/stubs/server-only.ts"),
    },
  },
  test: {
    name: "maindeck-server",
    environment: "node",
    setupFiles: ["../../test/setup.ts"],
    include: ["app/**/*.test.ts", "workflows/**/*.test.ts"],
    exclude: ["node_modules/**", "**/*.integration.test.ts"],
  },
});
