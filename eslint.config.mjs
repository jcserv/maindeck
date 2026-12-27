import { createRequire } from "node:module";
import { join } from "node:path";
import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import boundaries from "eslint-plugin-boundaries";
import importPlugin from "eslint-plugin-import";

const fromRoot = (path) => join(import.meta.dirname, path);
const appRequire = createRequire(fromRoot("apps/maindeck/package.json"));

const libShellRoles = [
  { path: "**/*queries.ts", importsPrismaClient: true },
  { path: "**/repo.ts", importsPrismaClient: true },
  { path: "**/*-repo.ts", importsPrismaClient: true },
  { path: "**/service.ts" },
  { path: "**/*-service.ts" },
];

const libShellNamed = [
  { path: "auth/server.ts", importsPrismaClient: true },
  { path: "auth/deck-access.ts" },
  { path: "auth/session.ts" },
  { path: "card/first-printing.ts" },
  { path: "deck/cache-tags.ts" },
  { path: "deck/card/editor-actions.ts" },
  { path: "deck/category/registry.ts" },
  { path: "deck/compare/external-fetch.ts" },
  { path: "deck/external/archidekt.ts" },
  { path: "deck/external/index.ts" },
  { path: "deck/external/moxfield.ts" },
  { path: "deck/external/url.ts" },
  { path: "deck/io/card-resolver.ts" },
  { path: "deck/io/intake.ts" },
  { path: "deck/io/printing-resolver.ts" },
  { path: "deck/io/resolve.ts" },
  { path: "deck/manabase/candidates.ts", importsPrismaClient: true },
  { path: "deck/mutation/apply.ts" },
  { path: "deck/mutation/revision.ts" },
  { path: "deck/mutation/runner.ts" },
  { path: "deck/mutation/snapshot.ts" },
  { path: "deck/wishlist-deck.ts" },
  { path: "search/card-search.ts", importsPrismaClient: true },
  { path: "search/commander-suggestions.ts" },
  { path: "staging/index.ts" },
  { path: "staging/local.ts" },
  { path: "user/feed.ts", importsPrismaClient: true },
];

const libShellModules = [...libShellRoles, ...libShellNamed];
const toLibGlobs = (modules) =>
  modules.map(({ path }) => `packages/lib/src/${path}`);
const libShellGlobs = toLibGlobs(libShellModules);
const prismaClientImporterGlobs = toLibGlobs(
  libShellModules.filter(({ importsPrismaClient }) => importsPrismaClient),
);

const reexportFromSelectors = [
  "ExportAllDeclaration",
  "ExportNamedDeclaration[source]",
];
const exportListSelectors = [
  "ExportAllDeclaration",
  "ExportNamedDeclaration:not([declaration])[specifiers.length>0]",
];
const restrictExports = (selectors) =>
  selectors.map((selector) => ({
    selector,
    message:
      "Do not re-export from another module. Export each name where it is declared, and import it from the module that defines it. See AGENTS.md.",
  }));

const testGlobs = ["**/*.test.ts", "**/*.test.tsx", "**/__tests__/**"];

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
            "apps/maindeck/instrumentation-client.ts",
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
      "no-restricted-syntax": ["error", ...restrictExports(exportListSelectors)],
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
    files: ["apps/maindeck/components/ui/**"],
    rules: {
      "no-restricted-syntax": ["error", ...restrictExports(reexportFromSelectors)],
    },
  },
  {
    files: ["apps/maindeck/app/_components/link.tsx"],
    rules: { "no-restricted-imports": "off" },
  },
  {
    files: ["apps/maindeck/**/*.{ts,tsx}", "packages/lib/src/**/*.{ts,tsx}"],
    ignores: [...prismaClientImporterGlobs, ...testGlobs],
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
    files: ["packages/lib/src/**/*.{ts,tsx}"],
    ignores: [...libShellGlobs, ...testGlobs],
    plugins: { boundaries },
    settings: {
      "boundaries/root-path": import.meta.dirname,
      "boundaries/files": [
        { pattern: "packages/lib/src/**", category: "lib" },
        { pattern: libShellGlobs, category: "lib-shell" },
        { pattern: "packages/db/src/db.ts", category: "prisma-client" },
        { pattern: "packages/clients/**", category: "service-client" },
      ],
    },
    rules: {
      "boundaries/dependencies": [
        "error",
        {
          default: "allow",
          checkAllOrigins: true,
          policies: [
            {
              disallow: {
                to: [
                  {
                    file: {
                      categories: [
                        "lib-shell",
                        "prisma-client",
                        "service-client",
                      ],
                    },
                  },
                  {
                    module: {
                      origin: "external",
                      source: ["next", "server-only"],
                    },
                  },
                ],
                dependency: { kind: "value" },
              },
              message:
                "Core modules in packages/lib may not import '{{dependency.source}}' at runtime: it is a shell module or performs IO. Use a type-only import, or see the shell lists in eslint.config.mjs.",
            },
          ],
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
