/**
 * The demo build (VITE_R4_WEB_DEMO=1) fits narrow screens: no page overflows
 * sideways (UX review 2026-12-30, web-classic-rubric-07; verified 2027-01-01:
 * Overview was 527 px wide and Report 460 px in a 375 px window).
 *
 * `dist/` holds the default build, so this file makes its own build in the
 * temporary directory. CI mounts the checkout read-only and has no network:
 * `--configLoader runner` keeps Vite from writing its compiled configuration
 * beside vite.config.ts.
 */

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { logIn, startEdge, type Edge } from "./edge";

const PACKAGE = join(import.meta.dirname, "..");
const VITE = join(PACKAGE, "node_modules/vite/bin/vite.js");

const answers = {
  "/gw/workflows": { status: "ok", count: 0, workflows: [] },
  "/gw/workflows/executions": { status: "ok", count: 0, executions: [], next_cursor: null },
  "/gw/jobs": { jobs: [] },
};

/** Every page of the demo build: its address and its heading. */
const PAGES = [
  ["", "Overview"],
  ["report", "Report"],
  ["artifacts", "Artifacts"],
  ["timeline", "Timeline"],
  ["graph", "Graph"],
  ["models", "Models"],
  ["jobs", "Jobs"],
  ["endpoints", "Endpoints"],
  ["assets", "Assets"],
  ["media", "Workflows and outputs"],
  ["media/review", "Media review"],
  ["local-input", "This computer"],
  ["publications", "Publications"],
  ["sessions", "Sessions"],
] as const;

let dist: string;
let edge: Edge;

test.beforeAll(() => {
  dist = mkdtempSync(join(tmpdir(), "r4-web-demo-"));
  execFileSync(process.execPath, [VITE, "build", "--configLoader", "runner", "--logLevel", "warn", "--outDir", dist, "--emptyOutDir"], {
    cwd: PACKAGE,
    env: { ...process.env, VITE_R4_WEB_DEMO: "1" },
  });
});
test.afterAll(() => rmSync(dist, { recursive: true, force: true }));

test.beforeEach(async ({ context }) => {
  edge = await startEdge({ dist, json: answers });
  await logIn(context, edge);
});
test.afterEach(() => edge.close());

for (const width of [320, 375, 768]) {
  test(`no page of the demo build is wider than a ${width} px window`, async ({ page }) => {
    await page.setViewportSize({ width, height: 812 });
    const wide: string[] = [];
    for (const [path, heading] of PAGES) {
      await page.goto(`${edge.url}/app/${path}`);
      await expect(page.getByRole("heading", { name: heading, level: 1, exact: true })).toBeVisible();
      await page.waitForLoadState("networkidle");
      const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      if (over > 0) wide.push(`/${path}: ${over} px`);
    }
    expect(wide).toEqual([]);
  });
}

test("the cards of Overview stand side by side where there is room, one under the other on a phone", async ({ page }) => {
  const tops = () => page.locator(".r4-two-col").last().evaluate((grid) => [...grid.children].map((card) => card.getBoundingClientRect().top));
  await page.goto(`${edge.url}/app/`);
  await expect(page.getByText("Demo data:")).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });
  const [left, right] = await tops();
  expect(left).toBe(right);
  await page.setViewportSize({ width: 375, height: 812 });
  const [first, second] = await tops();
  expect(second).toBeGreaterThan(first);
});
