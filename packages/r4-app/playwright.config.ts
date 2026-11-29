import { defineConfig } from "@playwright/test";

const executablePath = process.env.R4_CHROMIUM_EXECUTABLE;

export default defineConfig({
  testDir: "./tests/e2e",
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: "http://127.0.0.1:3001",
    browserName: "chromium",
    headless: true,
    launchOptions: executablePath !== undefined && executablePath.length > 0 ? { executablePath } : {},
    trace: "retain-on-failure",
  },
  webServer: {
    command: "bun run dev -- --host 127.0.0.1 --port 3001",
    url: "http://127.0.0.1:3001/app/next/rw1",
    reuseExistingServer: true,
    timeout: 30_000,
  },
});
