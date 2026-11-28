/// <reference types="vitest/config" />
/**
 * Build, dev server and tests of the web app (lane UX-W2).
 *
 * - `base`: where the app is served. `/app/next/` for the gateway until the
 *   flip (plan section 6); `r4 web` serves it at `/app/`. Set
 *   `R4_APP_BASE=/app/` at build time for that. The router reads the same
 *   value (`import.meta.env.BASE_URL`), so deep links follow.
 * - The CSP meta tag goes in at build only (csp.ts).
 * - `resolve.dedupe`: @r4/console-ui is imported by relative path and must
 *   use this package's React, not a second copy.
 */

import react from "@vitejs/plugin-react";
import { type Plugin, defineConfig } from "vite";

import { withCsp } from "./csp";

const DEFAULT_BASE = "/app/next/";

function appBase(): string {
  const base = process.env.R4_APP_BASE ?? DEFAULT_BASE;
  if (!base.startsWith("/") || !base.endsWith("/")) {
    throw new Error(`R4_APP_BASE must start and end with "/": ${base}`);
  }
  return base;
}

function strictCsp(): Plugin {
  return {
    name: "r4-strict-csp",
    apply: "build",
    transformIndexHtml: { order: "post", handler: (html: string) => withCsp(html) },
  };
}

const backend = process.env.R4_APP_DEV_BACKEND ?? "http://127.0.0.1:8000";

export default defineConfig({
  base: appBase(),
  plugins: [react(), strictCsp()],
  resolve: { dedupe: ["react", "react-dom"] },
  server: {
    port: 3001,
    proxy: {
      "/gw": { target: backend, changeOrigin: false },
      "/auth": { target: backend, changeOrigin: false },
    },
  },
  build: {
    outDir: "dist",
    sourcemap: false,
    modulePreload: { polyfill: false },
    assetsInlineLimit: 0,
  },
  test: {
    environment: "jsdom",
    include: ["tests/**/*.test.ts", "tests/**/*.test.tsx"],
    setupFiles: ["tests/setup.ts"],
    restoreMocks: true,
  },
});
