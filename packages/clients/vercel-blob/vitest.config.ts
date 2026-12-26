import { serverPackageProject } from "@maindeck/testutils/vitest";
import { defineProject, mergeConfig } from "vitest/config";

export default mergeConfig(serverPackageProject, defineProject({ test: { name: "client-vercel-blob" } }));
