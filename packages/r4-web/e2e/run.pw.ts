/**
 * Running a workflow and opening its outputs in the built console, as it is
 * deployed under /app/: where focus goes after each action, what a disabled
 * action looks like, and that the links stay inside the console.
 */

import { expect, test, type Page } from "@playwright/test";
import { logIn, startEdge, type Edge } from "./edge";

const NAME = "steplane_two_step_fixture";
const RUN = "wf-fixture00001";
const BUCKET = "scientist.default.fixture-output";

const plan = {
  status: "ok",
  plan_id: "plan-0123",
  digest: "sha256:0123",
  expires_at: "2026-12-31T02:20:43+00:00",
  signed: { workflow_name: NAME, version: "1.0.0" },
  workflow_name: NAME,
  version: "1.0.0",
  steps: [
    { name: "review", lane: "inproc", gate: true },
    { name: "produce", lane: "podman-staged", gate: false },
  ],
  lane: "podman-staged",
  max_wall_seconds: 7200,
  max_gpu_hours: 0,
};

const answers = {
  "/gw/workflows": {
    status: "ok",
    count: 1,
    workflows: [{ name: NAME, version: "1.0.0", versions: ["1.0.0"], description: "Two-step fixture" }],
  },
  [`/gw/workflows/${NAME}/package`]: {
    status: "ok",
    workflow_name: NAME,
    version: "1.0.0",
    versions: ["1.0.0"],
    description: "Two-step fixture",
    parameter_schema: {
      type: "object",
      required: ["bucket"],
      properties: { bucket: { type: "string" }, marker: { type: "string", default: "fixture" } },
    },
    steps: [],
  },
  [`/gw/workflows/${NAME}/plan`]: plan,
  [`/gw/workflows/${NAME}/commit`]: {
    status: "ok",
    action: "commit",
    execution_id: RUN,
    durable_job_id: "job-fixture0001",
    existing_run: false,
  },
  "/gw/workflows/executions": {
    status: "ok",
    count: 1,
    executions: [{ execution_id: RUN, status: "succeeded" }],
    next_cursor: null,
  },
  [`/gw/workflows/executions/${RUN}/outputs`]: {
    status: "ok",
    execution_id: RUN,
    execution_status: "succeeded",
    outputs_source: "run_record",
    outputs: [
      {
        step: "produce",
        bucket: BUCKET,
        key: `runs/${RUN}/produce/produced.txt`,
        size: 1536,
        provenance: { sha256: "d".repeat(64) },
        playback_candidates: [{ bucket: BUCKET, key: `runs/${RUN}/produce/clip.mp4`, kind: "video/mp4" }],
      },
      { step: "consume", bucket: BUCKET, key: `runs/${RUN}/consume/consumed.txt`, size: 12 },
    ],
  },
};

let edge: Edge;

test.beforeEach(async ({ context }) => {
  edge = await startEdge({ json: answers });
  // A page of the console is shown to a signed-in person only.
  await logIn(context, edge);
});
test.afterEach(() => edge.close());

function focusedId(page: Page): Promise<string> {
  return page.evaluate(() => document.activeElement?.id ?? "");
}

/** The element is inside the window, not below or above it. */
async function expectOnScreen(page: Page, selector: string) {
  await expect.poll(() => page.locator(selector).evaluate((element) => {
    const { top, bottom } = element.getBoundingClientRect();
    return top >= 0 && bottom <= window.innerHeight;
  })).toBe(true);
}

async function planRun(page: Page) {
  await page.goto(`${edge.url}/app/media`);
  await page.getByLabel("Workflow name").fill(NAME);
  await page.getByRole("button", { name: "Plan", exact: true }).press("Enter");
  await expect(page.getByRole("heading", { name: "Review plan" })).toBeVisible();
}

test("the navigation and /app/workflows lead to the page that runs a workflow", async ({ page }) => {
  await page.goto(`${edge.url}/app/jobs`);
  await page.getByRole("link", { name: "Workflows", exact: true }).first().click();
  await expect(page.getByRole("heading", { name: "Run a workflow" })).toBeVisible();

  await page.goto(`${edge.url}/app/workflows`);
  await expect(page).toHaveURL(`${edge.url}/app/media`);
  await expect(page.getByRole("heading", { name: "Run a workflow" })).toBeVisible();
});

test("the workflow name offers the registered workflows, and Show inputs lists what one takes", async ({ page }) => {
  await page.goto(`${edge.url}/app/media`);
  await expect(page.locator("datalist#workflow-names option")).toHaveCount(1);
  await expect(page.locator("datalist#workflow-names option")).toHaveAttribute("value", NAME);

  await page.getByLabel("Workflow name").fill(NAME);
  await page.getByRole("button", { name: "Show inputs" }).click();
  const inputs = page.getByTestId("workflow-inputs");
  await expect(inputs.getByRole("row", { name: /bucket string required/ })).toBeVisible();
  await inputs.getByRole("button", { name: "Fill template" }).click();
  expect(JSON.parse(await page.getByLabel("Input parameters (JSON)").inputValue()))
    .toEqual({ bucket: "", marker: "fixture" });
  await expect(page.getByLabel("Input files (one address per line)")).toBeHidden();
});

test("a disabled Start run looks disabled and says why", async ({ page }) => {
  await page.goto(`${edge.url}/app/media`);
  const start = page.getByRole("button", { name: "Start run" });
  await expect(start).toBeDisabled();
  await expect(start).toHaveAccessibleDescription("Request a plan first.");
  await expect(page.getByText("Request a plan first.")).toBeVisible();
  const look = (name: string) => page.getByRole("button", { name, exact: true }).evaluate((button) => {
    const style = getComputedStyle(button);
    return { opacity: Number(style.opacity), cursor: style.cursor };
  });
  expect(await look("Start run")).toEqual({ opacity: 0.45, cursor: "not-allowed" });
  expect(await look("Plan")).toEqual({ opacity: 1, cursor: "pointer" });
});

test("Plan, Start run and Review outputs each move focus to their result", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  await planRun(page);
  await expect(page.getByRole("heading", { name: "Review plan" })).toBeFocused();
  expect(await focusedId(page)).toBe("workflow-plan-heading");
  await expectOnScreen(page, "#workflow-plan-heading");

  const start = page.getByRole("button", { name: "Start run" });
  await expect(start).toBeEnabled();
  await expect(start).toHaveAccessibleDescription(new RegExp(`^Start run: ${NAME} 1\\.0\\.0\\.`));
  await start.press("Enter");

  await expect(page.getByRole("status").filter({ hasText: "Run started" })).toBeFocused();
  expect(await focusedId(page)).toBe("workflow-run-started");
  await expectOnScreen(page, "#workflow-run-started");
  // One plan starts one run: the same plan cannot be started twice.
  await expect(start).toBeDisabled();
  await expect(start).toHaveAccessibleDescription(/^This plan has been started\./);

  await page.getByRole("button", { name: "Review outputs" }).press("Enter");
  await expect(page.getByRole("heading", { name: `Outputs of run ${RUN}` })).toBeFocused();
  expect(await focusedId(page)).toBe("media-outputs-heading");
  await expectOnScreen(page, "#media-outputs-heading");
  // The first thing after the heading leads to errors and logs; then the files.
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Errors and logs of this run" })).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Review output" }).first()).toBeFocused();
});

test("what stops an action is said where the user is, and focus stays on the field to fill", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.goto(`${edge.url}/app/media`);

  // Plan without a name: the name field keeps the focus and says why.
  await page.getByRole("button", { name: "Plan", exact: true }).click();
  await expect(page.getByLabel("Workflow name")).toBeFocused();
  await expect(page.getByLabel("Workflow name")).toHaveAttribute("aria-invalid", "true");
  await expectOnScreen(page, "#workflow-name-error");

  // Fill template on text that is not JSON: the reason is at the button.
  await page.getByLabel("Workflow name").fill(NAME);
  await page.getByRole("button", { name: "Show inputs" }).click();
  const inputs = page.getByTestId("workflow-inputs");
  await page.getByLabel("Input parameters (JSON)").fill("{bad");
  await inputs.getByRole("button", { name: "Fill template" }).click();
  await expect(inputs.getByRole("alert")).toHaveText(/^Fix the JSON in Input parameters first/);
  await expectOnScreen(page, "#workflow-template-error");
  await expect(page.getByRole("region", { name: "Run a workflow" }).getByText(/Request error/)).toHaveCount(0);

  // Plan on the same text: the error is a result, so focus goes to it.
  await page.getByRole("button", { name: "Plan", exact: true }).press("Enter");
  expect(await focusedId(page)).toBe("workflow-run-error");
  await expectOnScreen(page, "#workflow-run-error");

  // Load outputs without a run id: focus stays in the field that needs it.
  await page.getByRole("button", { name: "Load outputs" }).click();
  await expect(page.getByLabel("Run id")).toBeFocused();
  await expect(page.getByLabel("Run id")).toHaveAttribute("aria-invalid", "true");
  await expect(page.locator("#execution-id-error")).toHaveText(/^Enter a run id/);
});

test("a recent run opens its outputs with focus on them; Browse folder moves to the bucket", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.goto(`${edge.url}/app/media`);
  await page.getByRole("button", { name: `Review recent run ${RUN}` }).click();
  await expect(page.getByRole("heading", { name: `Outputs of run ${RUN}` })).toBeFocused();

  await page.getByRole("button", { name: "Browse folder" }).first().click();
  await expect(page.getByRole("heading", { name: "Project bucket" })).toBeFocused();
  await expectOnScreen(page, "#project-bucket-heading");
  await expect(page.getByLabel("Prefix")).toHaveValue(`runs/${RUN}/produce/`);
});

test("Review output opens the review inside the console", async ({ page }) => {
  await page.goto(`${edge.url}/app/media`);
  await page.getByRole("button", { name: `Review recent run ${RUN}` }).click();
  const review = page.getByRole("link", { name: "Review output" }).first();
  await expect(review).toHaveAttribute("href", new RegExp("^/app/media/review\\?bucket="));
  await expect(page.getByRole("link", { name: "Review playback copy (video/mp4)" }))
    .toHaveAttribute("href", new RegExp("^/app/media/review\\?bucket="));

  await review.click();
  await expect(page).toHaveURL(new RegExp(`/app/media/review\\?bucket=.*execution_id=${RUN}$`));
  await expect(page.getByRole("link", { name: "Workflows", exact: true })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Run a workflow" })).toBeVisible();
});

test("an outputs row at phone width keeps the file name readable and the table scrolls in its box", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(`${edge.url}/app/media`);
  await page.getByRole("button", { name: `Review recent run ${RUN}` }).click();
  const file = page.locator("td.r4-file").first();
  await expect(file).toContainText("produced.txt");
  expect((await file.boundingBox())!.width).toBeGreaterThanOrEqual(200);
  await expect(page.getByRole("columnheader")).toHaveText(["File", "Step", "Size", "Actions"]);
  await expect(page.getByText('"sha256"')).toBeHidden();
});
