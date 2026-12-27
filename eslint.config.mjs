import { createRequire } from "node:module";
import { join } from "node:path";
import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import importPlugin from "eslint-plugin-import";

const fromRoot = (path) => join(import.meta.dirname, path);
const appRequire = createRequire(fromRoot("apps/maindeck/package.json"));

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    plugins: { import: importPlugin },
    settings: {
      "import/resolver": {
        typescript: {
          alwaysTryTypes: true,
          project: [
            "apps/*/tsconfig.json",
            "packages/*/tsconfig.json",
            "packages/clients/*/tsconfig.json",
          ].map(fromRoot),
        },
        node: true,
      },
      "import/internal-regex": "^@maindeck/",
      next: { rootDir: fromRoot("apps/maindeck") },
      react: { version: appRequire("react/package.json").version },
    },
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "warn",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
          destructuredArrayIgnorePattern: "^_",
        },
      ],
      "import/no-cycle": [
        "error",
        { maxDepth: 10, ignoreExternal: true },
      ],
      "import/no-unused-modules": [
        "warn",
        {
          unusedExports: true,
          missingExports: false,
          src: [
            "apps/maindeck/app/**/*.{ts,tsx}",
            "apps/maindeck/components/**/*.{ts,tsx}",
            "apps/maindeck/workflows/**/*.{ts,tsx}",
            "apps/cdc/src/**/*.ts",
            "packages/*/src/**/*.ts",
            "packages/clients/*/src/**/*.ts",
          ].map(fromRoot),
          ignoreExports: [
            "apps/maindeck/app/**/page.tsx",
            "apps/maindeck/app/**/layout.tsx",
            "apps/maindeck/app/**/route.ts",
            "apps/maindeck/app/**/loading.tsx",
            "apps/maindeck/app/**/error.tsx",
            "apps/maindeck/app/**/global-error.tsx",
            "apps/maindeck/app/**/opengraph-image.tsx",
            "apps/maindeck/app/sitemap.ts",
            "apps/maindeck/app/robots.ts",
            "apps/maindeck/components/ui/**",
            "**/*.test.ts",
            "**/*.test.tsx",
            "**/*-global-setup.ts",
          ].map(fromRoot),
        },
      ],
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "next/link",
              message:
                "Import the wrapper from '@/app/_components/link' instead. See AGENTS.md.",
            },
          ],
        },
      ],
      complexity: ["warn", 20],
      "max-lines-per-function": [
        "warn",
        { max: 200, skipBlankLines: true, skipComments: true, IIFEs: true },
      ],
      "max-lines": [
        "warn",
        { max: 600, skipBlankLines: true, skipComments: true },
      ],
    },
  },
  {
    files: ["apps/maindeck/app/_components/link.tsx"],
    rules: { "no-restricted-imports": "off" },
  },
  {
    files: ["apps/maindeck/**/*.{ts,tsx}", "packages/lib/src/**/*.{ts,tsx}"],
    ignores: [
      "packages/lib/src/**/*queries.ts",
      "packages/lib/src/**/repo.ts",
      "packages/lib/src/**/*-repo.ts",
      "**/*.test.ts",
      "**/*.test.tsx",
      "**/__tests__/**",
      "packages/lib/src/auth/auth.ts",
      "packages/lib/src/search/card-search.ts",
      "packages/lib/src/deck/manabase/candidates.ts",
      "packages/lib/src/user/feed.ts",
    ],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          paths: ["@maindeck/db", "@maindeck/db/db"].map((name) => ({
            name,
            allowTypeImports: true,
            message:
              "Only *queries.ts and repository modules (repo.ts, *-repo.ts) in packages/lib may import the Prisma client. See docs/adr/0003-repository-and-service-function-modules.md.",
          })),
        },
      ],
    },
  },
  {
    files: ["apps/maindeck/app/**/opengraph-image.tsx"],
    rules: { "@next/next/no-img-element": "off" },
  },
  {
    // Large interactive UI surfaces with inherent state/branch fan-out.
    // The header-search bars are also under active iterative refactor.
    files: [
      "apps/maindeck/app/_components/header-search/deck-mode-bar.tsx",
      "apps/maindeck/app/_components/header-search/simple-bar.tsx",
      "apps/maindeck/app/_components/builder/move-card-menu.tsx",
      "apps/maindeck/app/_components/builder/printing-carousel.tsx",
      "apps/maindeck/app/_components/search/search-form.tsx",
    ],
    rules: {
      "max-lines-per-function": "off",
      "max-lines": "off",
      complexity: "off",
    },
  },
  {
    files: ["**/*.test.ts", "**/*.test.tsx", "**/__tests__/**/*.{ts,tsx}"],
    rules: {
      "max-lines-per-function": "off",
      "max-lines": "off",
      complexity: "off",
    },
  },
  globalIgnores([
    "**/.next/**",
    "**/out/**",
    "**/build/**",
    "**/next-env.d.ts",
    "**/coverage/**",
    "**/.venv/**",
    "**/.workflow-data/**",
    "**/.workflow-vitest/**",
    "packages/db/src/generated/**",
    "docs/hifi-poc/**",
    "docs/backlog/**",
    "apps/maindeck/app/.well-known",
    ".claude/**",
  ]),
]);

export default eslintConfig;
