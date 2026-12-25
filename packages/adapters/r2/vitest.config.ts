import { defineProject } from "vitest/config";

export default defineProject({
  test: { name: "adapter-r2", environment: "node", include: ["src/**/*.test.ts"] },
});
