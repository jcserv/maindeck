import { packageProject } from "@maindeck/testutils/vitest";
import { defineProject, mergeConfig } from "vitest/config";

export default mergeConfig(packageProject, defineProject({ test: { name: "adapter-clickhouse" } }));
