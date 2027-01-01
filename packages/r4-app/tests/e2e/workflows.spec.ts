/**
 * The Workflows page in a real browser (UX review 2026-12-30:
 * web-next-rubric-30, with web-next-persona-01, -rubric-28 and -rubric-29 at
 * phone width). Hermetic: every `/auth` and `/gw` request is answered here;
 * nothing reaches a backend.
 */

import { type Page, type Route, expect, test } from "@playwright/test";

import { BUILT_APP_URL } from "../../playwright.config";

test.use({ baseURL: BUILT_APP_URL });

const NAME = "steplane_two_step_fixture";
const VERSION = "1.0.0";
const RUN = "wf-fixture00001";
const BUCKET = "scientist.default.fixture";

const SESSION = {
  user_id: "scientist",
  email: "ada@example.org",
  is_admin: false,
  project_id: "default",
  project_memberships: ["default"],
  membership_mode: "token",
  expires_at: null,
};

const DESCRIBE = {
  status: "ok",
  workflow_name: NAME,
  version: VERSION,
  versions: [VERSION],
  source_sha256: "a".repeat(64),
  description: "Synthetic uploaded-step fixture",
  parameter_schema: { type: "object", properties: { bucket: { type: "string" }, marker: { type: "string" } }, required: ["bucket"] },
  steps: [
    { name: "review", gate: true, depends_on: [] },
    { name: "produce", entrypoint: "two_step:Produce", depends_on: ["review"] },
  ],
};

const EXECUTION = {
  status: "ok",
  execution: {
    execution_id: RUN,
    workflow_name: NAME,
    workflow_version: VERSION,
    source_sha256: "a".repeat(64),
    status: "running",
    progress: 0.25,
    durable_job_id: "job-fixture0001",
    params: { bucket: BUCKET },
    steps: [
      { name: "review", status: "waiting_approval", started_at: 1_767_085_200, finished_at: null, progress: 0 },
      { name: "produce", status: "pending", progress: 0 },
      { name: "consume", status: "pending", progress: 0 },
    ],
    gates: {},
    cancel_requested: false,
  },
};

const BUCKETS = {
  buckets: [{ bucket: BUCKET, output_bucket: `${BUCKET}-output`, owner: "scientist", project: "default", kind: "personal", alias: "fixture", access: [] }],
};

const SHA = "a".repeat(64);
const DIGEST = "b".repeat(64);
const EXPIRES = "2099-01-01T00:00:00+00:00";

function outputKey(step: string, name: string): string {
  return `runs/${RUN}/${step}/${name}`;
}

/** The plan the service signs for exactly the parameters the page sent. */
function planFor(parameters: unknown): Record<string, unknown> {
  const bound = { workflow_name: NAME, version: VERSION, source_sha256: SHA };
  const placement = { lane: "podman-staged", partition: null, account: null, gpu_steps: 0, max_wall_seconds: 7200, max_gpu_hours: 0 };
  const step = { gate: false, gpu: false, gpus: 0, attempts: 1 };
  return {
    status: "ok",
    plan_id: `plan-${DIGEST.slice(0, 24)}`,
    digest: DIGEST,
    expires_at: EXPIRES,
    ...bound,
    ...placement,
    steps: [
      { ...step, name: "review", lane: "inproc", gate: true, attempt_seconds: 0, max_wall_seconds: 0 },
      { ...step, name: "produce", lane: "podman-staged", attempt_seconds: 3600, max_wall_seconds: 3600 },
    ],
    quota: { active_units: 0, max_units: 0 },
    auto_commit_max_gpu_hours: null,
    require_plan: true,
    auto_commit_allowed: false,
    requires_intent: false,
    grant_id: null,
    signed: { project_id: "default", user_id: "scientist", ...bound, parameters, input_files: null, ...placement, expires_at: EXPIRES },
  };
}

const COMMIT = {
  status: "ok",
  action: "commit",
  workflow_name: NAME,
  workflow_version: VERSION,
  source_sha256: SHA,
  execution_id: RUN,
  durable_job_id: "job-fixture0001",
  plan_id: `plan-${DIGEST.slice(0, 24)}`,
  existing_run: false,
};

const FINISHED = {
  status: "ok",
  execution: {
    ...EXECUTION.execution,
    status: "succeeded",
    progress: 1,
    steps: [
      { name: "review", status: "succeeded", started_at: 1_767_085_200, finished_at: 1_767_085_260, progress: 1 },
      { name: "produce", status: "succeeded", started_at: 1_767_085_260, finished_at: 1_767_085_320, progress: 1 },
    ],
  },
};

const RESULTS = {
  status: "ok",
  execution_id: RUN,
  execution_status: "succeeded",
  progress: 1,
  workflow_version: VERSION,
  source_sha256: SHA,
  durable_job_id: "job-fixture0001",
  results: { steps: { produce: { output_keys: [outputKey("produce", "produced.txt")], extra: {} } }, final: null },
};

const OUTPUTS = {
  status: "ok",
  execution_id: RUN,
  execution_status: "succeeded",
  outputs_source: "run_record",
  outputs: [
    {
      step: "produce",
      bucket: `${BUCKET}-output`,
      key: outputKey("produce", "produced.txt"),
      provenance: {
        bucket: `${BUCKET}-output`,
        key: outputKey("produce", "produced.txt"),
        execution_id: RUN,
        step: "produce",
        source_kind: "step_output",
        sha256_state: "verified",
        sha256: "d".repeat(64),
        size: 7,
        content_type: "text/plain",
      },
    },
  ],
};

/** What a finished run answers, by the last part of the request path. */
const FINISHED_RUN: Readonly<Record<string, unknown>> = { commit: COMMIT, [RUN]: FINISHED, results: RESULTS, outputs: OUTPUTS };

function json(route: Route, body: unknown, status = 200): Promise<void> {
  return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}

function answer(route: Route, decisions: string[]): Promise<void> {
  const request = route.request();
  const path = new URL(request.url()).pathname;
  if (path.endsWith("/gw/workflows")) {
    return json(route, { status: "ok", count: 1, workflows: [{ name: NAME, version: VERSION, versions: [VERSION], description: DESCRIBE.description }] });
  }
  if (path.endsWith(`/gw/workflows/${NAME}`)) return json(route, DESCRIBE);
  if (path.endsWith("/gw/workflows/no_such_workflow")) return json(route, { detail: "Workflow 'no_such_workflow' not found" }, 404);
  if (path.endsWith("/gw/buckets")) return json(route, BUCKETS);
  if (path.endsWith(`/executions/${RUN}`)) return json(route, EXECUTION);
  if (path.endsWith("/steps/review/approve")) {
    decisions.push(request.postData() ?? "");
    const steps = EXECUTION.execution.steps.map((step) => (step.name === "review" ? { ...step, status: "rejected" } : step));
    return json(route, { ...EXECUTION, execution: { ...EXECUTION.execution, status: "failed", steps } });
  }
  return json(route, { snapshots: [], count: 0 });
}

/** Returns the bodies of the gate decisions the page sent. */
async function serve(page: Page): Promise<string[]> {
  const decisions: string[] = [];
  await page.route("**/auth/**", (route) => json(route, SESSION));
  await page.route("**/gw/**", (route) => answer(route, decisions));
  return decisions;
}

/** A run that is prepared, started and already finished, with one output to check. */
function answerFinishedRun(route: Route): Promise<void> {
  const request = route.request();
  const last = new URL(request.url()).pathname.split("/").pop() ?? "";
  if (last === "plan") return json(route, planFor((request.postDataJSON() as { parameters: unknown }).parameters));
  if (last === "manifest") return json(route, { detail: "no manifest" }, 404);
  const body = FINISHED_RUN[last];
  return body === undefined ? route.fallback() : json(route, body);
}

function height(page: Page, selector: string): Promise<number> {
  return page.locator(selector).evaluate((element) => element.getBoundingClientRect().height);
}

/** The table cells whose single word is drawn on more than one line. */
function brokenWords(page: Page, table: string): Promise<string[]> {
  return page.evaluate((selector) => {
    const broken: string[] = [];
    for (const cell of document.querySelectorAll(`${selector} th, ${selector} td`)) {
      const text = (cell.textContent ?? "").trim();
      if (text === "" || /\s/.test(text)) continue;
      const range = document.createRange();
      range.selectNodeContents(cell);
      const lines = new Set(Array.from(range.getClientRects()).map((rect) => Math.round(rect.top)));
      if (lines.size > 1) broken.push(text);
    }
    return broken;
  }, table);
}

function pageOverflows(page: Page): Promise<boolean> {
  return page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
}

for (const width of [375, 768, 1440] as const) {
  test(`one-line fields keep their height and a workflow can be picked at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 812 });
    await serve(page);
    await page.goto("/app/next/workflows");

    // The workflows the user may run are listed; nothing has to be remembered (persona-01).
    const choose = page.getByRole("button", { name: `Use ${NAME} version ${VERSION}` });
    await expect(choose).toBeVisible();
    expect(await height(page, "#r4-workflow-ref")).toBeLessThan(60);
    expect(await height(page, "#r4-workflow-execution-id")).toBeLessThan(60);

    await choose.click();
    await expect(page.locator("#r4-workflow-ref")).toHaveValue(`${NAME}@${VERSION}`);
    await expect(page.getByRole("heading", { name: "Prepare run" })).toBeVisible();
    // The pressed button is disabled during the lookup: the focus moves on to the next step, not to the page body.
    await expect(page.getByRole("heading", { name: "Prepare run" })).toBeFocused();
    expect(await height(page, "#r4-workflow-bucket-alias")).toBeLessThan(60);
    expect(await height(page, '[data-workflow-parameter="marker"]')).toBeLessThan(60);
    expect(await pageOverflows(page)).toBe(false);
  });
}

test("a failed Find is explained directly under the field at 375px", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await serve(page);
  await page.goto("/app/next/workflows");
  const field = page.locator("#r4-workflow-ref");
  await field.fill("no_such_workflow@1.0.0");
  await page.getByRole("button", { name: "Find workflow" }).click();

  const alert = page.locator(".r4-workflow-describe [role='alert']");
  await expect(alert).toContainText("No workflow named no_such_workflow with that version was found.");
  await expect(alert.getByText("Code: not_found")).toBeHidden();
  const fieldBox = (await field.boundingBox())!;
  const alertBox = (await alert.boundingBox())!;
  const headingBox = (await page.getByRole("heading", { level: 1 }).boundingBox())!;
  expect(alertBox.y).toBeGreaterThan(fieldBox.y);
  expect(alertBox.y).toBeGreaterThan(headingBox.y);
  // Nothing but the Find button and the hint is between the field and its message.
  expect(alertBox.y - (fieldBox.y + fieldBox.height)).toBeLessThan(160);
  await expect(field).toHaveValue("no_such_workflow@1.0.0");
  await expect(field).toBeFocused();
});

for (const width of [375, 1440] as const) {
  test(`the run's step table keeps words whole and Reject asks first at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 812 });
    const decisions = await serve(page);
    await page.goto(`/app/next/workflows/${RUN}`);
    await expect(page.getByRole("heading", { name: `Run ${RUN}: running` })).toBeVisible();

    // A page opened on a run shows the run before the list of workflows.
    const runTop = (await page.getByRole("heading", { name: `Run ${RUN}: running` }).boundingBox())!.y;
    const listTop = (await page.getByRole("heading", { name: "Workflows you can run" }).boundingBox())!.y;
    expect(runTop).toBeLessThan(listTop);

    // Words are not split inside cells; a table wider than the page scrolls in its own box (rubric-30).
    expect(await brokenWords(page, ".r4-workflow-dag")).toEqual([]);
    expect(await pageOverflows(page)).toBe(false);
    expect(await height(page, "#r4-workflow-execution-id")).toBeLessThan(60);
    await expect(page.locator(".r4-workflow-dag")).toContainText("waiting for approval");
    await expect(page.locator(".r4-workflow-execution-status")).toContainText("25%");

    // Reject asks once, naming the step and the run (rubric-28).
    const reject = page.getByRole("button", { name: "Reject…" });
    await reject.scrollIntoViewIfNeeded();
    await reject.click();
    await expect(page.getByText(`Reject step review of run ${RUN}?`)).toBeVisible();
    await expect(page.getByRole("button", { name: "Keep waiting" })).toBeFocused();
    expect(decisions).toEqual([]);
    await page.getByRole("button", { name: "Keep waiting" }).click();
    await expect(page.getByRole("button", { name: "Approve", exact: true })).toBeVisible();
    expect(decisions).toEqual([]);

    await page.getByRole("button", { name: "Reject…" }).click();
    await page.getByRole("button", { name: "Reject and end run" }).click();
    await expect(page.getByText("Rejected step review. The run has ended and cannot be resumed.")).toBeVisible();
    expect(decisions.map((body) => JSON.parse(body) as unknown)).toEqual([{ approved: false, comment: "" }]);
  });
}

test("a finished run with an output to check fits the page at 375px, and the focus follows each step", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await serve(page);
  await page.route("**/gw/workflows/**", answerFinishedRun);
  await page.goto("/app/next/workflows");

  const choose = page.getByRole("button", { name: `Use ${NAME} version ${VERSION}` });
  await choose.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Prepare run" })).toBeFocused();

  await page.locator("#r4-workflow-bucket").selectOption(BUCKET);
  await page.getByRole("button", { name: "Prepare run" }).click();
  await expect(page.getByRole("heading", { name: "Check the plan of the run" })).toBeFocused();
  await page.getByRole("button", { name: "Start run" }).click();

  // The output's key and its 64-character checksum wrap inside the row (rubric-30).
  const outputs = page.locator(".r4-workflow-downloads");
  await expect(outputs).toContainText("d".repeat(64));
  await expect(outputs.getByRole("button", { name: /Verify output produce/ })).toBeVisible();
  expect(await pageOverflows(page)).toBe(false);
});
