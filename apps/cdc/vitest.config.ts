import { defineProject } from "vitest/config";

export default defineProject({
  test: { name: "cdc", environment: "node", include: ["src/**/*.test.ts"] },
});
