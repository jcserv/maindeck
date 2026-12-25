import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { loadConfig } from "#cdc/config";
import { createStateStore } from "#cdc/state";
import type { TestCase } from "./harness";

const USAGE = "Usage: node cdc/e2e/harness/run.ts <all|compare|list|test name...>";
const e2eDir = path.dirname(import.meta.dirname);
const cdcDir = path.dirname(e2eDir);

// Node needs the .ts extension, which this repository's tsconfig rejects in a static import.
const load = (file: string) =>
  import(new URL(`./${file}.ts`, import.meta.url).href) as Promise<unknown>;

function loadEnvironment(): void {
  const envFile = process.env["CDC_ENV_FILE"] ?? path.join(cdcDir, ".env");
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  process.loadEnvFile(path.join(cdcDir, "config.env"));
}

async function loadTests(): Promise<Map<string, TestCase>> {
  const files = (await fs.readdir(e2eDir)).filter((file) => file.endsWith(".ts")).sort();
  const tests = new Map<string, TestCase>();
  for (const file of files) {
    const name = path.basename(file, ".ts");
    const loaded = (await load(`../${name}`)) as { default: TestCase };
    tests.set(name, loaded.default);
  }
  return tests;
}

async function createLocalHarness() {
  loadEnvironment();
  const config = loadConfig(process.env);
  if (
    config.source !== "docker" ||
    config.catalog !== "local" ||
    !["localhost", "127.0.0.1"].includes(config.wrapperAddress.host)
  ) {
    throw new Error("The harness changes data, so it runs only against the local Docker stack");
  }
  const { createStack, repoDir, run, waitFor } = (await load("stack")) as typeof import("./stack");
  const { capturedTables, compare, formatComparison } = (await load(
    "compare",
  )) as typeof import("./compare");
  const { createHarness } = (await load("harness")) as typeof import("./harness");
  const store = createStateStore(config.stateFile);
  const harness = createHarness({
    stack: createStack(config),
    store,
    repoDir,
    run,
    waitFor,
    capturedTables,
    compare,
    formatComparison,
  });
  return { harness, formatComparison };
}

function judge(
  { knownFailure }: Extract<TestCase, { run: unknown }>,
  error: string | null,
): { result: string; detail: string } {
  if (knownFailure && error?.includes(knownFailure.error)) {
    return { result: "KNOWN FAILURE", detail: knownFailure.reason };
  }
  if (error) return { result: "FAIL", detail: error.split("\n")[0] ?? "" };
  if (knownFailure) {
    return { result: "FAIL", detail: "Passed, so remove its knownFailure mark" };
  }
  return { result: "PASS", detail: "" };
}

async function runTests(tests: [string, TestCase][]): Promise<number> {
  const { harness } = await createLocalHarness();
  const results: { name: string; result: string; seconds: number; detail: string }[] = [];
  for (const [name, test] of tests) {
    if ("skip" in test) {
      results.push({ name, result: "SKIPPED", seconds: 0, detail: test.skip });
      continue;
    }
    console.log(`\n${name} (spec test ${test.spec}): ${test.proves}`);
    const startedAt = Date.now();
    let error: string | null = null;
    try {
      await harness.prepare();
      await test.run(harness);
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
      console.log(`  ${error}`);
    }
    const seconds = Math.round((Date.now() - startedAt) / 1000);
    const { result, detail } = judge(test, error);
    console.log(`  ${result} in ${seconds}s`);
    results.push({ name, result, seconds, detail });
  }

  console.log("\nSummary");
  for (const { name, result, seconds, detail } of results) {
    console.log(`  ${result.padEnd(14)} ${name.padEnd(28)} ${`${seconds}s`.padStart(6)}  ${detail}`);
  }

  console.log("\nCleaning up");
  await harness.prepare();
  await harness.drain();
  await harness.close();
  return results.some(({ result }) => result === "FAIL") ? 1 : 0;
}

async function runCompare(): Promise<number> {
  const { harness, formatComparison } = await createLocalHarness();
  const results = await harness.compareAll();
  await harness.close();
  console.log(formatComparison(results));
  const different = results.filter(({ problems }) => problems.length > 0).length;
  console.log(different > 0 ? `FAIL: ${different} tables differ` : "PASS: every table is equal");
  return different > 0 ? 1 : 0;
}

async function main(): Promise<number> {
  const names = process.argv.slice(2);
  if (names.length === 0) throw new Error(USAGE);
  if (names[0] === "compare") return runCompare();
  const tests = await loadTests();
  if (names[0] === "list") {
    for (const [name, test] of tests) {
      console.log(`${name.padEnd(28)} ${test.proves}${"skip" in test ? ` (skipped: ${test.skip})` : ""}`);
    }
    return 0;
  }
  const selected = names[0] === "all" ? [...tests.keys()] : names;
  return runTests(
    selected.map((name) => {
      const test = tests.get(name);
      if (!test) throw new Error(`Unknown test ${name}; run "pnpm cdc:test list"`);
      return [name, test];
    }),
  );
}

try {
  process.exitCode = await main();
} catch (err) {
  console.error(err);
  process.exitCode = 1;
}
