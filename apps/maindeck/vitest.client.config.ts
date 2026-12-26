import { resolve } from "node:path";
import { serverOnlyAlias } from "@maindeck/testutils/vitest";
import { defineProject } from "vitest/config";

Object.assign(process.env, { NODE_ENV: "test" });

export default defineProject({
  resolve: {
    alias: {
      "@": resolve(__dirname, "./"),
      ...serverOnlyAlias,
    },
  },
  test: {
    name: "maindeck-client",
    environment: "jsdom",
    setupFiles: ["./test/setup.client.ts"],
    include: ["app/**/*.test.tsx", "components/**/*.test.tsx"],
  },
});
