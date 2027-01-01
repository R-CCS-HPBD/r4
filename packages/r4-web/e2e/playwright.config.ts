import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";

/** Browser tests of the built console: `bun run build && bun run test:browser`. */
export default defineConfig({
  testDir: ".",
  // Not *.test.ts or *.spec.ts: `bun test` would run those as unit tests.
  testMatch: "*.pw.ts",
  // CI mounts the checkout read-only.
  outputDir: join(tmpdir(), "r4-web-browser-results"),
  forbidOnly: true,
  fullyParallel: true,
  workers: 2,
  retries: 0,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  reporter: "list",
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "firefox", use: { ...devices["Desktop Firefox"] } },
  ],
});
