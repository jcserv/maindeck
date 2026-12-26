import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkMigrations,
  type Finding,
  type Migration,
} from "../migration-check";

const BASE: Migration = {
  name: "0_base",
  sql: `
    CREATE TYPE "zone" AS ENUM ('MAINBOARD');
    CREATE TABLE "card" (
      "id" SERIAL NOT NULL,
      "qty" INTEGER,
      "ratio" REAL,
      "price" DECIMAL(10,2),
      "seen_at" TIMESTAMP(3),
      "label" VARCHAR(20),
      "ids" INTEGER[],
      "zone" "zone",
      "area" geometry(Point, 4326),
      CONSTRAINT "card_pkey" PRIMARY KEY ("id")
    );`,
};

async function check(
  sql: string,
  isCaptured: (table: string) => boolean = () => true,
  hasModel: (table: string) => boolean = () => true,
): Promise<Finding[]> {
  const findings = await checkMigrations(
    [BASE, { name: "1_change", sql }],
    isCaptured,
    hasModel,
  );
  return findings.filter((f) => f.migration === "1_change");
}

async function outcomes(sql: string): Promise<string[]> {
  return (await check(sql)).map((f) => f.classification);
}

describe("checkMigrations", () => {
  it.each([
    [`ALTER TABLE "card" ALTER COLUMN "qty" SET DATA TYPE BIGINT;`, "pass"],
    [`ALTER TABLE "card" ALTER COLUMN "id" TYPE BIGINT USING "id"::bigint;`, "pass"],
    [`ALTER TABLE "card" ALTER COLUMN "ratio" TYPE DOUBLE PRECISION;`, "pass"],
    [`ALTER TABLE "card" ALTER COLUMN "price" TYPE DECIMAL(12,2);`, "pass"],
    [`ALTER TABLE "card" ALTER COLUMN "seen_at" TYPE TIMESTAMP(6);`, "pass"],
    [`ALTER TABLE "card" ALTER COLUMN "label" TYPE TEXT;`, "pass"],
    [`ALTER TABLE "card" ALTER COLUMN "zone" TYPE TEXT;`, "pass"],
    [`ALTER TABLE "card" ALTER COLUMN "qty" TYPE SMALLINT;`, "block"],
    [`ALTER TABLE "card" ALTER COLUMN "qty" TYPE TEXT;`, "block"],
    [`ALTER TABLE "card" ALTER COLUMN "label" TYPE INTEGER USING "label"::integer;`, "block"],
    [`ALTER TABLE "card" ALTER COLUMN "price" TYPE DECIMAL(12,3);`, "block"],
    [`ALTER TABLE "card" ALTER COLUMN "price" TYPE DECIMAL(8,2);`, "block"],
    [`ALTER TABLE "card" ALTER COLUMN "seen_at" TYPE TIMESTAMP(0);`, "block"],
    [`ALTER TABLE "card" ALTER COLUMN "seen_at" TYPE TIMESTAMPTZ(3);`, "block"],
    [`ALTER TABLE "card" ALTER COLUMN "ids" TYPE BIGINT[];`, "block"],
    [`ALTER TABLE "card" ALTER COLUMN "qty" TYPE INTEGER[] USING ARRAY["qty"];`, "block"],
    [`ALTER TABLE "card" ALTER COLUMN "area" TYPE geometry(Polygon, 4326);`, "block"],
  ])("judges a type change against the column's current type: %s", async (sql, expected) => {
    expect(await outcomes(sql)).toEqual([expected]);
  });

  it("flags a compatible type change whose USING rewrites existing values", async () => {
    const [finding] = await check(
      `ALTER TABLE "card" ALTER COLUMN "label" TYPE TEXT USING upper("label");`,
    );
    expect(finding).toMatchObject({ classification: "flag", action: "Backfill" });
    expect(await outcomes(
      `ALTER TABLE "card" ALTER COLUMN "label" TYPE TEXT USING "zone"::text;`,
    )).toEqual(["flag"]);
  });

  it("refuses to judge a type change when the current type is unknown", async () => {
    expect(
      await outcomes(`
        ALTER TABLE "ghost" RENAME TO "spirit";
        ALTER TABLE "spirit" RENAME COLUMN "x" TO "y";
        ALTER TABLE "spirit" ALTER COLUMN "y" TYPE BIGINT;`),
    ).toEqual(["unclassified", "flag", "unclassified"]);
  });

  it("tells the author to update primary_key only when the column is in the key", async () => {
    const mentionsKey = async (sql: string) =>
      (await check(sql)).map((f) => f.action?.includes("primary_key") ?? false);

    expect(
      await mentionsKey(`
        ALTER TABLE "card" RENAME COLUMN "qty" TO "amount";
        ALTER TABLE "card" RENAME COLUMN "id" TO "key";
        ALTER TABLE "card" DROP COLUMN "amount";
        ALTER TABLE "card" DROP COLUMN "key";`),
    ).toEqual([false, true, false, true]);
    expect(
      await mentionsKey(`
        CREATE TABLE "a" ("x" INTEGER PRIMARY KEY, "y" INTEGER);
        ALTER TABLE "a" RENAME TO "b";
        ALTER TABLE "b" DROP COLUMN "y", DROP COLUMN "x";`),
    ).toEqual([false, false, false, true]);
    expect(
      await mentionsKey(`
        ALTER TABLE "card" DROP CONSTRAINT "card_pkey", DROP COLUMN "id";
        ALTER TABLE "card" ADD CONSTRAINT "card_pkey" PRIMARY KEY USING INDEX "card_key";
        ALTER TABLE "card" DROP COLUMN "qty";`),
    ).toEqual([true, false, true, true]);
  });

  it("passes the enum swap Prisma generates when a value is removed", async () => {
    const findings = await outcomes(`
      CREATE TYPE "zone_new" AS ENUM ('SIDEBOARD');
      ALTER TABLE "card" ALTER COLUMN "zone" TYPE "zone_new" USING ("zone"::text::"zone_new");
      ALTER TYPE "zone" RENAME TO "zone_old";
      ALTER TYPE "zone_new" RENAME TO "zone";
      DROP TYPE "zone_old";
      ALTER TABLE "card" ALTER COLUMN "zone" TYPE "zone_old";`);
    expect(new Set(findings)).toEqual(new Set(["pass"]));
  });

  it("follows types through renames, added columns, and earlier type changes", async () => {
    const findings = await check(`
      ALTER TABLE "card" RENAME COLUMN "qty" TO "amount";
      ALTER TABLE "card" RENAME TO "cards";
      ALTER TABLE "cards" ALTER COLUMN "amount" TYPE BIGINT;
      ALTER TABLE "cards" ALTER COLUMN "amount" TYPE INTEGER;
      ALTER TABLE "cards" ADD COLUMN "extra" SMALLINT;
      ALTER TABLE "cards" ALTER COLUMN "extra" TYPE INTEGER;`);
    expect(findings.map((f) => f.classification)).toEqual([
      "flag",
      "unclassified",
      "pass",
      "block",
      "flag",
      "pass",
    ]);
  });

  it.each([
    `ALTER TABLE "card" ADD COLUMN "cost" DECIMAL;`,
    `ALTER TABLE "card" ADD COLUMN "costs" NUMERIC[];`,
    `ALTER TABLE "card" ALTER COLUMN "price" TYPE NUMERIC;`,
    `CREATE TABLE "sale" ("id" INTEGER, "total" NUMERIC);`,
  ])("blocks a numeric without precision even on an uncaptured table: %s", async (sql) => {
    const findings = await check(sql, () => false);
    expect(findings.map((f) => f.classification)).toContain("block");
  });

  it.each([
    [`ALTER TABLE "card" ADD COLUMN "lang" TEXT NOT NULL DEFAULT 'en';`, "Backfill"],
    [`ALTER TABLE "card" ADD COLUMN "seq" BIGSERIAL;`, "Backfill"],
    [`ALTER TABLE "card" ADD COLUMN "seq" INTEGER GENERATED ALWAYS AS IDENTITY;`, "Backfill"],
    [
      `ALTER TABLE "card" ADD COLUMN "twice" INTEGER GENERATED ALWAYS AS ("qty" * 2) STORED;`,
      "Add the column to debezium.source.column.exclude.list",
    ],
    [`ALTER TABLE "card" RENAME COLUMN "qty" TO "amount";`, "Backfill, rebuild views"],
    [`ALTER TABLE "card" DROP COLUMN "qty";`, "Rebuild views"],
    [`ALTER TYPE "zone" RENAME VALUE 'MAINBOARD' TO 'MAIN';`, "Backfill"],
    [
      `CREATE TABLE "sale" ("id" INTEGER);`,
      "Run pnpm cdc:setup right after the migration and add a dbt model in dbt/models/staging/, as section 6 of docs/runbook/cdc.md describes; to keep the table out, add it to CDC_EXCLUDED_TABLES in apps/cdc/config.env",
    ],
  ])("flags %s", async (sql, action) => {
    const [finding, ...rest] = await check(sql);
    expect(finding).toMatchObject({ classification: "flag", action });
    expect(rest).toEqual([]);
  });

  it("blocks a new captured table that has no dbt model", async () => {
    const sql = `CREATE TABLE "api_token" ("id" INTEGER);`;
    const [finding] = await check(sql, () => true, () => false);
    expect(finding?.classification).toBe("block");
    expect(await check(sql, () => false, () => false)).toMatchObject([
      { classification: "pass" },
    ]);
  });

  it.each([
    [`ALTER TABLE "card" DROP CONSTRAINT "card_pkey";`, ["flag"]],
    [`ALTER TABLE "card" ADD CONSTRAINT "card_pkey" PRIMARY KEY ("id", "qty");`, ["flag"]],
    [`ALTER TABLE "card" ADD COLUMN "key" TEXT PRIMARY KEY;`, ["flag"]],
    [`ALTER TABLE "card" ADD COLUMN "key" SERIAL PRIMARY KEY;`, ["flag"]],
    [
      `ALTER TABLE "card" RENAME CONSTRAINT "card_pkey" TO "a";
       ALTER INDEX "a" RENAME TO "b";
       ALTER TABLE "card" DROP CONSTRAINT "b";`,
      ["pass", "pass", "flag"],
    ],
    [
      `CREATE TABLE "sale" ("id" INTEGER PRIMARY KEY);
       ALTER TABLE "sale" DROP CONSTRAINT "sale_pkey";`,
      ["flag", "flag"],
    ],
    [
      `ALTER TABLE "card" ADD PRIMARY KEY USING INDEX "card_key";
       ALTER TABLE "card" DROP CONSTRAINT "card_key";`,
      ["flag", "flag"],
    ],
  ])("flags a primary key change, however the key was named: %s", async (sql, expected) => {
    const findings = await check(sql);
    expect(findings.map((f) => f.classification)).toEqual(expected);
    expect(findings.at(-1)?.action).toMatch(/primary_key.*dbt\/models\/staging\//);
  });

  it("passes primary key changes on uncaptured tables", async () => {
    const findings = await check(
      `ALTER TABLE "card" DROP CONSTRAINT "card_pkey", ADD PRIMARY KEY ("qty");`,
      () => false,
    );
    expect(findings.map((f) => f.classification)).toEqual(["pass", "pass"]);
  });

  it("reports each action of a multi-action ALTER TABLE separately", async () => {
    const findings = await check(`
      -- a leading comment is not part of the statement
      ALTER TABLE "card" ADD COLUMN "é" TEXT, DROP COLUMN "qty", ALTER COLUMN "price" TYPE TEXT;
      ALTER TYPE "zone" ADD VALUE 'COMPANION';`);
    expect(findings.map((f) => [f.change, f.classification])).toEqual([
      ["public.card.é: add column", "flag"],
      ["public.card.qty: drop column", "flag"],
      ["public.card.price: incompatible type change", "block"],
      ["AlterEnumStmt", "pass"],
    ]);
    expect(findings[0]?.statement).toBe(
      `ALTER TABLE "card" ADD COLUMN "é" TEXT, DROP COLUMN "qty", ALTER COLUMN "price" TYPE TEXT`,
    );
    expect(findings[3]?.statement).toBe(`ALTER TYPE "zone" ADD VALUE 'COMPANION'`);
  });

  it.each([
    `CREATE INDEX "i" ON "card" ("qty");`,
    `ALTER INDEX "i" RENAME TO "j";`,
    `ALTER INDEX "i" SET (fillfactor = 70);`,
    `ALTER TABLE "card" ADD CONSTRAINT "c" CHECK ("qty" > 0);`,
    `ALTER TABLE "card" DROP CONSTRAINT "c";`,
    `ALTER TABLE "card" RENAME CONSTRAINT "c" TO "d";`,
    `ALTER TABLE "card" ALTER COLUMN "qty" SET DEFAULT 1;`,
    `ALTER TABLE "card" REPLICA IDENTITY FULL;`,
    `ALTER TYPE "pair" RENAME TO "couple";`,
    `ALTER VIEW "v" SET SCHEMA "other";`,
    `CREATE MATERIALIZED VIEW "m" AS SELECT 1;`,
    `UPDATE "card" SET "qty" = 1;`,
  ])("passes %s", async (sql) => {
    expect(await outcomes(sql)).toEqual(["pass"]);
  });

  it.each([
    `ALTER TABLE "card" REPLICA IDENTITY DEFAULT;`,
    `ALTER TABLE "card" SET UNLOGGED;`,
    `ALTER TABLE "card" SET SCHEMA "archive";`,
    `DROP TABLE "card";`,
    `DROP TABLE "public"."card";`,
    `CREATE TABLE "copy" (LIKE "card");`,
    `CREATE TABLE "part" PARTITION OF "card" DEFAULT;`,
    `CREATE TABLE "typed" OF "some_type";`,
    `CREATE TABLE "copy" AS SELECT * FROM "card";`,
    `ALTER TYPE "pair" ADD ATTRIBUTE "x" INTEGER;`,
    `ALTER TYPE "pair" RENAME ATTRIBUTE "x" TO "y";`,
    `ALTER TYPE "zone" SET SCHEMA "archive";`,
    `ALTER TYPE "pair" SET (STORAGE = plain);`,
    `ALTER TABLE ALL IN TABLESPACE "a" SET TABLESPACE "b";`,
  ])("does not silently pass %s", async (sql) => {
    expect(await outcomes(sql)).toEqual(["unclassified"]);
  });

  it("ignores changes to uncaptured and temporary tables", async () => {
    const uncaptured = await check(
      `ALTER TABLE "card" ALTER COLUMN "qty" TYPE TEXT;
       ALTER TABLE "card" ADD COLUMN "lang" TEXT DEFAULT 'en';
       ALTER TABLE "card" RENAME COLUMN "qty" TO "amount";
       ALTER TABLE "card" RENAME TO "cards";
       DROP TABLE "cards";`,
      (table) => table !== "public.card" && table !== "public.cards",
    );
    expect(uncaptured.map((f) => f.classification)).toEqual(Array(5).fill("pass"));

    expect(
      await outcomes(`
        CREATE TEMPORARY TABLE "t1" AS SELECT 1 AS "x";
        CREATE TEMPORARY TABLE "t2" ("x" INTEGER);
        ALTER TABLE "t2" DROP COLUMN "x";
        DROP TABLE "t1", "t2";`),
    ).toEqual(["pass", "pass", "pass", "pass", "pass"]);
  });

  it("classifies statements nested inside a DO block", async () => {
    const findings = await check(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns) THEN
          ALTER TABLE "card" ALTER COLUMN "qty" TYPE TEXT;
        END IF;
      END $$;`);
    expect(findings).toEqual([
      expect.objectContaining({
        classification: "block",
        statement: `ALTER TABLE "card" ALTER COLUMN "qty" TYPE TEXT`,
      }),
    ]);
  });

  it("does not silently pass SQL it cannot see inside a DO block", async () => {
    expect(
      await outcomes(`DO $$ BEGIN EXECUTE 'ALTER TABLE card DROP COLUMN qty'; END $$;`),
    ).toEqual(["unclassified"]);
    expect(await outcomes(`DO LANGUAGE plpython3u $$ pass $$;`)).toEqual(["unclassified"]);
  });

  it("names the migration when its SQL does not parse", async () => {
    await expect(check("ALTER TABEL card;")).rejects.toThrow(/1_change.*syntax error/);
  });

  it("classifies every statement in the migration history", async () => {
    const root = join(import.meta.dirname, "../../../../packages/db/prisma/migrations");
    const history = readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map(({ name }) => ({
        name,
        sql: readFileSync(join(root, name, "migration.sql"), "utf8"),
      }));

    const findings = await checkMigrations(history, () => true, () => true);

    expect(findings.length).toBeGreaterThan(history.length);
    expect(
      findings.filter((f) => ["block", "unclassified"].includes(f.classification)),
    ).toEqual([]);
  });
});
