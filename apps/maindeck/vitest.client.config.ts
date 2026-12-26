import { resolve } from "node:path";
import { clientProject } from "@maindeck/testutils/vitest";
import { defineProject, mergeConfig } from "vitest/config";

Object.assign(process.env, { NODE_ENV: "test" });

export default mergeConfig(
  clientProject,
  defineProject({
    resolve: { alias: { "@": resolve(__dirname, "./") } },
    test: {
      name: "maindeck-client",
      include: ["app/**/*.test.tsx", "components/**/*.test.tsx"],
    },
  }),
);
