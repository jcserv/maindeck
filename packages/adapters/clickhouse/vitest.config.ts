import { defineProject } from "vitest/config";

export default defineProject({
  test: { name: "adapter-clickhouse", environment: "node", include: ["src/**/*.test.ts"] },
});
