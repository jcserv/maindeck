import type { TestCase } from "./harness/harness";

export default {
  spec: "9",
  proves: "the Neon slot survives 48 idle hours",
  skip: "needs a Neon project and 48 hours",
} satisfies TestCase;
