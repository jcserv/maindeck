import { serverPackageProject } from "@maindeck/testutils/vitest";
import { defineProject, mergeConfig } from "vitest/config";

export default mergeConfig(
  serverPackageProject,
  defineProject({
    test: {
      name: "lib",
      exclude: ["node_modules/**", "**/*.integration.test.ts"],
    },
  }),
);
