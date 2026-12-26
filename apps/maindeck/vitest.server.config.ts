import { resolve } from "node:path";
import { serverProject } from "@maindeck/testutils/vitest";
import { defineProject, mergeConfig } from "vitest/config";

export default mergeConfig(
  serverProject,
  defineProject({
    resolve: { alias: { "@": resolve(__dirname, "./") } },
    test: {
      name: "maindeck-server",
      include: ["app/**/*.test.ts", "workflows/**/*.test.ts"],
      exclude: ["node_modules/**", "**/*.integration.test.ts"],
    },
  }),
);
