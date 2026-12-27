import { resolve } from "node:path";
import type { NextConfig } from "next";
import { loadEnvConfig, updateInitialEnv } from "@next/env";
import { withWorkflow } from "workflow/next";
import { parseOtlpKeyValues } from "@maindeck/utils/otlp";

const workspaceRoot = resolve(__dirname, "../..");

const { parsedEnv } = loadEnvConfig(
  workspaceRoot,
  process.env.NODE_ENV === "development",
  console,
  true,
);
updateInitialEnv(parsedEnv ?? {});

const otelServiceName = process.env["OTEL_EXPORTER_OTLP_ENDPOINT"]?.trim()
  ? process.env["OTEL_SERVICE_NAME"]?.trim() || "maindeck"
  : undefined;

const nextConfig: NextConfig = {
  serverExternalPackages: ["@clickhouse/clickstack-node"],
  env: {
    NEXT_PUBLIC_OTEL_BROWSER_SERVICE_NAME: otelServiceName
      ? `${otelServiceName}-browser`
      : "",
    NEXT_PUBLIC_OTEL_RESOURCE_ATTRIBUTES: JSON.stringify(
      parseOtlpKeyValues(process.env["OTEL_RESOURCE_ATTRIBUTES"]),
    ),
  },
  cacheComponents: true,
  reactCompiler: true,
  outputFileTracingRoot: workspaceRoot,
  turbopack: { root: workspaceRoot },
  experimental: {
    inlineCss: true,
    optimizePackageImports: [
      "lucide-react",
      "@base-ui/react",
      "@dnd-kit/core",
      "@dnd-kit/sortable",
      "@dnd-kit/utilities",
    ],
  },
  images: {
    formats: ["image/avif", "image/webp"],
    minimumCacheTTL: 31536000,
    qualities: [65, 75, 80],
    remotePatterns: [
      {
        protocol: "https",
        hostname: "cards.scryfall.io",
      },
    ],
  },
  async rewrites() {
    return [
      {
        source: "/insights/vitals.js",
        destination: "https://cdn.vercel-insights.com/v1/speed-insights/script.js",
      },
      {
        source: "/insights/events.js",
        destination: "https://cdn.vercel-insights.com/v1/script.js",
      },
      {
        source: "/hfi/events/:slug*",
        destination: "https://vitals.vercel-insights.com/v1/:slug*",
      },
      {
        source: "/hfi/vitals",
        destination: "https://vitals.vercel-insights.com/v2/vitals",
      },
    ];
  },

  async headers() {
    // script-src includes the two Vercel Insights origins that are proxied via
    // rewrites() — cdn.vercel-insights.com (speed insights + events script)
    // and vitals.vercel-insights.com (telemetry endpoint).
    // Shipped as Report-Only so we can observe violations before enforcing.
    const csp = [
      "script-src 'self' https://cdn.vercel-insights.com https://vitals.vercel-insights.com",
      "frame-ancestors 'none'",
    ].join("; ");

    const securityHeaders = [
      {
        key: "Content-Security-Policy-Report-Only",
        value: csp,
      },
      {
        key: "Strict-Transport-Security",
        value: "max-age=63072000; includeSubDomains; preload",
      },
      {
        key: "X-Content-Type-Options",
        value: "nosniff",
      },
      {
        key: "Referrer-Policy",
        value: "strict-origin-when-cross-origin",
      },
    ];

    return [{ source: "/(.*)", headers: securityHeaders }];
  },
};

export default withWorkflow(nextConfig);
