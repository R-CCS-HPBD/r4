import { defineConfig } from "@playwright/test";

const executablePath = process.env.R4_CHROMIUM_EXECUTABLE;

/** The production build under `vite preview`: the specs of the real app
 * (tests/e2e/activity.spec.ts) run against it, with every `/auth` and
 * `/gw` request answered inside the browser. The dev server below serves
 * the dev-only design proof (`/app/next/rw1`). */
function port(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

/** Two sessions on one machine (parallel lanes) each set their own ports:
 * `R4_APP_E2E_PORT` (the built app, default 3002) and
 * `R4_APP_E2E_DEV_PORT` (the dev server, default 3001). */
const BUILT_PORT = port("R4_APP_E2E_PORT", 3002);
const DEV_PORT = port("R4_APP_E2E_DEV_PORT", 3001);
const DEV_URL = `http://127.0.0.1:${DEV_PORT}`;
export const BUILT_APP_URL = `http://127.0.0.1:${BUILT_PORT}`;
/** The e2e run builds into its own directory (git-ignored, under
 * node_modules), never into `dist/`, which `bun run build` and whoever
 * serves it own. */
const BUILT_DIR = "node_modules/.r4-app-e2e/dist";

export default defineConfig({
  testDir: "./tests/e2e",
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: DEV_URL,
    browserName: "chromium",
    headless: true,
    launchOptions: executablePath !== undefined && executablePath.length > 0 ? { executablePath } : {},
    trace: "retain-on-failure",
  },
  webServer: [
    {
      command: `bun run dev -- --host 127.0.0.1 --port ${DEV_PORT}`,
      url: `${DEV_URL}/app/next/rw1`,
      reuseExistingServer: true,
      timeout: 30_000,
    },
    {
      command:
        `bun x vite build --outDir ${BUILT_DIR} --emptyOutDir && node scripts/check-dist.mjs ${BUILT_DIR} && ` +
        `bun x vite preview --outDir ${BUILT_DIR} --host 127.0.0.1 --port ${BUILT_PORT} --strictPort`,
      url: `${BUILT_APP_URL}/app/next/`,
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
