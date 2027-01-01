/**
 * Model Services, Media review and the way from a finished run to its
 * outputs, in a real browser (UX review 2026-12-30: web-next-rubric-31,
 * -rubric-32, -rubric-33, -rubric-34). Hermetic: every `/auth` and `/gw`
 * request is answered here; nothing reaches a backend.
 */

import AxeBuilder from "@axe-core/playwright";
import { type Page, type Route, expect, test } from "@playwright/test";

import { BUILT_APP_URL } from "../../playwright.config";

// The dark scheme: the colours these tests name are the dark palette's
// (the light one is tests/e2e/first-run-theme.spec.ts).
test.use({ baseURL: BUILT_APP_URL, colorScheme: "dark" });

const RUN = "wf-fixture00001";
const OUTPUT_BUCKET = "scientist.default.fixture-output";

const SESSION = {
  user_id: "scientist",
  email: "ada@example.org",
  is_admin: false,
  project_id: "default",
  project_memberships: ["default"],
  membership_mode: "token",
  expires_at: null,
};

function registryRow(type: string, name: string): Record<string, unknown> {
  return { model_id: `id-${name}`, name, scope: "project", model_type: type, status: "available", capabilities: {} };
}

const MODELS: Readonly<Record<string, unknown>> = {
  "/gw/ops/connect-info": { default_models: { chat: "svc-chat", asr: "svc-asr" }, role_models: { chat: ["chat-small"] } },
  "/gw/models": {
    models: [{ name: "chat-large" }, registryRow("llm", "chat-small"), registryRow("embedding", "embed-catalog"), registryRow("future", "unknown-model")],
    total: 4,
  },
  "/gw/llm/v1/models": { data: [{ id: "chat-small" }, { id: "embed-catalog" }, { id: "svc-vision2" }] },
};

const EXECUTION = {
  status: "ok",
  execution: {
    execution_id: RUN,
    workflow_name: "steplane_two_step_fixture",
    workflow_version: "1.0.0",
    source_sha256: "a".repeat(64),
    status: "succeeded",
    progress: 1,
    durable_job_id: "job-fixture0001",
    params: { bucket: "scientist.default.fixture" },
    steps: [{ name: "render", status: "succeeded", started_at: 1_767_085_200, finished_at: 1_767_085_260, progress: 1 }],
    gates: {},
    cancel_requested: false,
  },
};

const RESULTS = {
  status: "ok",
  execution_id: RUN,
  execution_status: "succeeded",
  progress: 1,
  workflow_version: "1.0.0",
  source_sha256: "a".repeat(64),
  durable_job_id: "job-fixture0001",
  results: { steps: { render: { output_keys: [`runs/${RUN}/render/final.mov`], extra: {} } }, final: null },
};

const OUTPUTS = {
  status: "ok",
  execution_id: RUN,
  execution_status: "succeeded",
  outputs_source: "run_record",
  outputs: [
    {
      step: "render",
      bucket: OUTPUT_BUCKET,
      key: `runs/${RUN}/render/final.mov`,
      size: 1234,
      provenance: {
        bucket: OUTPUT_BUCKET,
        key: `runs/${RUN}/render/final.mov`,
        execution_id: RUN,
        step: "render",
        source_kind: "step_output",
        sha256_state: "verified",
        sha256: "d".repeat(64),
        size: 1234,
        content_type: "video/quicktime",
      },
      playback_candidates: [{ bucket: OUTPUT_BUCKET, key: `runs/${RUN}/render/final.mp4`, kind: "video/mp4" }],
    },
  ],
};

const RUN_ANSWERS: Readonly<Record<string, unknown>> = { [RUN]: EXECUTION, results: RESULTS, outputs: OUTPUTS };

function json(route: Route, body: unknown, status = 200): Promise<void> {
  return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}

function answer(route: Route): Promise<void> {
  const path = new URL(route.request().url()).pathname;
  const models = MODELS[path];
  if (models !== undefined) return json(route, models);
  const last = path.split("/").pop() ?? "";
  if (last === "manifest") return json(route, { detail: "no manifest" }, 404);
  const run = RUN_ANSWERS[last];
  if (run !== undefined) return json(route, run);
  return json(route, { snapshots: [], count: 0, workflows: [] });
}

async function serve(page: Page): Promise<void> {
  await page.route("**/auth/**", (route) => json(route, SESSION));
  await page.route("**/gw/**", (route) => answer(route));
}

function pageOverflows(page: Page): Promise<boolean> {
  return page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
}

async function contrastViolations(page: Page, within: string): Promise<unknown[]> {
  const result = await new AxeBuilder({ page }).include(within).withRules(["color-contrast"]).analyze();
  return result.violations;
}

/** The pills and cells of the table whose words are cut inside a word. */
function cutWords(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const cut: string[] = [];
    for (const pill of document.querySelectorAll(".r4-ms-table .r4-ms-operation, .r4-ms-table thead th")) {
      const words = (pill.textContent ?? "").trim().split(/\s+/).length;
      const range = document.createRange();
      range.selectNodeContents(pill);
      const lines = new Set(Array.from(range.getClientRects()).map((rect) => Math.round(rect.top)));
      if (lines.size > words) cut.push(pill.textContent ?? "");
    }
    return cut;
  });
}

for (const width of [375, 768, 1440] as const) {
  test(`Model Services is readable, in plain words, and fits the window at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await serve(page);
    await page.goto("/app/next/models");
    await expect(page.getByRole("heading", { level: 1, name: "Model Services" })).toBeVisible();
    await expect(page.locator(".r4-ms-table tbody tr").first()).toBeVisible();

    // rubric-31: the heading and the notices meet contrast; one colour scheme with the shell.
    expect(await contrastViolations(page, ".r4-model-services")).toEqual([]);
    const colours = await page.evaluate(() => {
      const css = (selector: string, property: string) => getComputedStyle(document.querySelector(selector)!).getPropertyValue(property);
      return { heading: css(".r4-model-services h1", "color"), panel: css(".r4-ms-panel", "background-color"), text: css("body", "color") };
    });
    expect(colours.heading).toBe(colours.text);
    expect(colours.panel).not.toBe("rgb(255, 255, 255)");

    // rubric-31: no sideways scroll of the page; the table fits its card or scrolls inside it.
    expect(await pageOverflows(page)).toBe(false);
    const table = await page.locator(".r4-ms-table-scroll").evaluate((box) => ({ inner: box.scrollWidth, outer: box.clientWidth, scrolls: getComputedStyle(box).overflowX }));
    expect(table.scrolls).toBe("auto");
    if (width === 1440) expect(table.inner).toBeLessThanOrEqual(table.outer);
    expect(await cutWords(page)).toEqual([]);
    const lastColumn = page.locator(".r4-ms-table tbody tr").first().locator("td").last();
    await lastColumn.scrollIntoViewIfNeeded();
    await expect(lastColumn).toBeInViewport({ ratio: 1 });
    expect(await pageOverflows(page)).toBe(false);

    // rubric-32: statuses and reasons in words; the agent's model is said at the top.
    await expect(page.locator(".r4-ms-agent")).toContainText("The model cannot be changed from this page.");
    await expect(page.locator(".r4-ms-table")).not.toContainText(/adapters_required|unsupported_in_browser|registry_entry|served_listed/);
    await page.getByRole("button", { name: /^chat-large/ }).click();
    await expect(page.locator(".r4-ms-detail")).toContainText("This entry in the model list is incomplete.");
    await page.getByRole("button", { name: /^embed-catalog/ }).click();
    // rubric-31: where the details are under the table, choosing a model brings them into view.
    await expect(page.locator(".r4-ms-detail h2")).toHaveText("embed-catalog");
    await expect(page.locator(".r4-ms-detail h2")).toBeInViewport({ ratio: 1 });
    // rubric-31: the table's sentence wraps in its card; it is not cut by the scrolling box.
    const note = await page.locator("#r4-ms-matrix-note").evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return { right: rect.right, window: window.innerWidth, clipped: element.scrollWidth > element.clientWidth, inScroller: element.closest(".r4-ms-table-scroll") !== null };
    });
    expect(note.inScroller).toBe(false);
    expect(note.clipped).toBe(false);
    expect(note.right).toBeLessThanOrEqual(note.window);
    await expect(page.getByRole("button", { name: "Test embedding" })).toBeVisible();
    await expect(page.locator(".r4-ms-detail details.r4-ms-technical")).not.toHaveAttribute("open", "");
    expect(await contrastViolations(page, ".r4-model-services")).toEqual([]);
  });
}

test("a finished run leads to its outputs, and Media review is in the navigation", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await serve(page);
  await page.goto(`/app/next/workflows/${RUN}`);

  // rubric-34: the run's outputs are one click away, with the run's id.
  const link = page.getByRole("link", { name: "Review the outputs of this run" });
  await expect(link).toHaveAttribute("href", `/app/next/media/run/${RUN}`);
  await link.click();
  await expect(page).toHaveURL(new RegExp(`/app/next/media/run/${RUN}$`));
  await expect(page.getByRole("heading", { level: 1, name: "Media review" })).toBeInViewport();
  await expect(page.locator("#r4-media-execution-id")).toHaveValue(RUN);
  await expect(page.getByRole("region", { name: "Execution outputs" })).toContainText(`runs/${RUN}/render/final.mov`);
  expect(await page.evaluate(() => document.activeElement?.id)).toBe("r4-app-main");

  // rubric-33: raw metadata is closed; the review link is the classic console's, under /app/, never the site root.
  await expect(page.locator(".r4-media-outputs details").first()).not.toHaveAttribute("open", "");
  const review = page.getByRole("link", { name: "Review playback candidate in the classic console (opens a new tab)" });
  const href = await review.getAttribute("href");
  expect(href).toBe(`/app/media/review?bucket=${OUTPUT_BUCKET}&key=${encodeURIComponent(`runs/${RUN}/render/final.mp4`)}&execution_id=${RUN}`);
  await expect(review).toHaveAttribute("target", "_blank");
  expect(await page.locator('a[href^="/media/"]').count()).toBe(0);
  expect(await contrastViolations(page, ".r4-media-review")).toEqual([]);

  // Back returns to the run; the navigation reaches Media review on its own.
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/app/next/workflows/${RUN}$`));
  await page.getByRole("button", { name: "Media review", exact: true }).click();
  await expect(page).toHaveURL(/\/app\/next\/media$/);
  await expect(page.locator("#r4-media-execution-id")).toHaveValue("");
});

test("when no model list can be read the page says so and shows no zero counts (rubric-32)", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route("**/auth/**", (route) => json(route, SESSION));
  await page.route("**/gw/**", (route) => json(route, { detail: "down" }, 503));
  await page.goto("/app/next/models");
  await expect(page.locator(".r4-model-services [role=alert]")).toHaveText("The model lists could not be read. Press Refresh to try again.");
  await expect(page.locator(".r4-ms-family-counts")).toHaveCount(0);
  await expect(page.locator(".r4-ms-table")).toHaveCount(0);
  await expect(page.locator(".r4-model-services")).not.toContainText("No models were found");
  await expect(page.getByRole("button", { name: "Refresh" })).toBeVisible();
});

test("a run id that does not exist is answered in words on Media review (rubric-34)", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.route("**/auth/**", (route) => json(route, SESSION));
  await page.route("**/gw/**", (route) => json(route, { detail: "not found" }, 404));
  await page.goto("/app/next/media/run/wf-nosuchrun");
  const region = page.getByRole("region", { name: "Execution outputs" });
  await expect(region.getByRole("alert")).toHaveText("No run with this ID was found in project default. Check the ID, or open the run from Workflows.");
  await expect(region.locator(".r4-media-failure details")).not.toHaveAttribute("open", "");
  expect(await contrastViolations(page, ".r4-media-review")).toEqual([]);
  expect(await pageOverflows(page)).toBe(false);
});
