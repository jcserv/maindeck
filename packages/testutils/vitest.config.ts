import { defineProject, mergeConfig } from "vitest/config";
import { packageProject } from "./src/vitest";

export default mergeConfig(
  packageProject,
  defineProject({ test: { name: "testutils" } }),
);
