/**
 * The list pages (Jobs, Sessions, Models, Endpoints, Assets, Publications):
 * their tables on narrow screens, the way from a job to its run, a failed
 * load, and the question before a session is archived.
 */

import { expect, test, type Page } from "@playwright/test";
import { logIn, startEdge, type Edge } from "./edge";

const LONG_URI = "s3://scientist.default/publications/pub-round-0007-alignment-of-all-stations/draft.md";

const JOBS = [
  {
    job_id: "job-fixture0001", job_type: "workflow", status: "running", project_id: "default",
    venue: "site-a", created_at: "2026-12-30T03:04:05Z", updated_at: "2026-12-30T03:05:00Z",
    parent_job_id: null, fan_out_child_job_ids: ["job-fixture0001-c0", "job-fixture0001-c1"],
    spec: { execution_id: "wf-fixture00001" },
  },
  {
    job_id: "job-history-1", job_type: "workflow_step", status: "failed", project_id: "default",
    venue: "site-a", created_at: "2026-12-29T03:04:05Z", spec: { execution_id: "wf-history-1" },
  },
  {
    job_id: "job-import-07", job_type: "source_import", status: "cancelled", project_id: "default",
    venue: "site-a", created_at: "2026-12-28T03:04:05Z", spec: {},
  },
];

const SESSION = {
  session_id: "s-rich", name: "Fit all stations", state: "ongoing", venue: "site-a",
  updated_at: 1798595513, revision: 3,
};

const answers = {
  "/gw/workflows": { status: "ok", count: 0, workflows: [] },
  "/gw/workflows/executions": {
    status: "ok", count: 1, next_cursor: null,
    executions: [{ execution_id: "wf-history-1", status: "failed", durable_job_id: "job-history-1" }],
  },
  "/gw/workflows/executions/wf-history-1/outputs": {
    execution_id: "wf-history-1", execution_status: "failed", outputs_source: "run_record", outputs: [],
  },
  "/gw/knowledge/graph": { nodes: [], edges: [] },
  "/gw/jobs": { jobs: JOBS, total: JOBS.length },
  "/gw/jobs/job-history-1": {
    ...JOBS[1],
    attempts: [{
      attempt_id: "att-1", attempt_no: 1, status: "failed", started_at: "2026-12-29T03:04:10Z",
      ended_at: "2026-12-29T03:09:00Z", exit_reason: "step align exited with code 2",
    }],
  },
  "/gw/companion/sessions": {
    snapshots: [SESSION, { ...SESSION, session_id: "s-limited", name: "Limited", state: "error" }],
    count: 2,
  },
  "/gw/companion/sessions/s-rich": { ...SESSION, message_count: 4 },
  "/gw/companion/sessions/s-rich/archive": { session_id: "s-rich", archived: true },
  "/gw/models": {
    total: 2,
    models: [
      { model_id: "m1", name: "kimi-k3.1-pro", scope: "project", model_type: "llm", status: "available", project_id: "default", visibility_source: "grant" },
      { model_id: "m2", name: "aligner-large-v2", scope: "user", model_type: "vision", status: "staging", project_id: null, visibility_source: "owner" },
    ],
  },
  "/gw/endpoints": {
    endpoints: [{
      job_id: "ep-fixture-0001", backend_job_id: "slurm-123456", project_id: "default",
      model: "kimi-k3.1-pro", host: "192.0.2.41", port: 8000, status: "provisioning",
      ready_at: "2026-12-30T01:10:00Z",
    }],
  },
  "/gw/assets/": {
    snapshot_hash: "f".repeat(64),
    rows: [
      { kind: "workflow", asset_id: "workflow:lane_two_step_alignment_of_all_stations@1.4.2", status: "active", scope: "project", title: "Two-step alignment" },
      { kind: "model", asset_id: "model:kimi-k3.1-pro", status: "available", scope: "project", title: "Kimi" },
    ],
  },
  "/gw/assets/patch/": { snapshot_hash: "f".repeat(64), upserts: [], tombstones: [], same: true },
  "/gw/artifacts": [{
    id: "artifact-pub-7", artifact_type: "result", name: "publication record pub-round-0007",
    uri: "s3://scientist.default/publications/pub-round-0007.json",
    metadata: {
      publication_id: "pub-round-0007", kind: "record", title: "Alignment of all stations",
      content_uri: LONG_URI, claims: 2, evidence: 3,
    },
  }],
};

const PAGES = ["jobs", "sessions", "models", "endpoints", "assets", "publications"];

let edge: Edge;

test.beforeEach(async ({ context }) => {
  edge = await startEdge({ json: answers });
  await logIn(context, edge);
});
test.afterEach(() => edge.close());

/** How far the page is wider than the window: 0 when it fits. */
function overflow(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
}

interface TableShape {
  /** Left padding of the first header cell, in px. */
  headPadding: number;
  /** The narrowest cell of the first row, in px. */
  narrowestCell: number;
  /** The table scrolls inside its own box. */
  wrapped: boolean;
}

function tableShape(page: Page): Promise<TableShape> {
  return page.locator("main table").first().evaluate((table) => {
    const head = table.querySelector("th")!;
    const cells = Array.from(table.querySelectorAll("tbody tr:first-child > td"));
    const wrap = table.closest(".r4-table-wrap");
    return {
      headPadding: parseFloat(getComputedStyle(head).paddingLeft),
      narrowestCell: Math.min(...cells.map((cell) => cell.getBoundingClientRect().width)),
      wrapped: wrap !== null && getComputedStyle(wrap).overflowX === "auto",
    };
  });
}

for (const viewport of [{ width: 375, height: 812 }, { width: 768, height: 1024 }]) {
  test.describe(`at ${viewport.width} px`, () => {
    test.use({ viewport });

    for (const name of PAGES) {
      test(`${name}: the page fits the width and the table's cells have room`, async ({ page }) => {
        await page.goto(`${edge.url}/app/${name}`);
        await expect(page.locator("main table").first()).toBeVisible();
        expect(await overflow(page)).toBe(0);
        const shape = await tableShape(page);
        expect(shape.wrapped).toBe(true);
        expect(shape.headPadding).toBeGreaterThanOrEqual(8);
        expect(shape.narrowestCell).toBeGreaterThanOrEqual(60);
      });
    }

    test("publications: the address breaks in long pieces and Download draft stays whole", async ({ page }) => {
      await page.goto(`${edge.url}/app/publications`);
      const download = page.getByRole("link", { name: "Download draft" });
      await expect(download).toBeVisible();
      const lines = await download.evaluate((link) => {
        const style = getComputedStyle(link);
        const inner = link.getBoundingClientRect().height
          - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
        return inner / parseFloat(style.lineHeight);
      });
      expect(lines).toBeLessThan(1.5);
      const cell = page.getByRole("cell", { name: /s3:\/\/scientist\.default/ });
      expect((await cell.boundingBox())!.width).toBeGreaterThanOrEqual(180);
    });

    test("sessions: View detail is in sight without scrolling the table", async ({ page }) => {
      await page.goto(`${edge.url}/app/sessions`);
      const view = page.getByRole("button", { name: "View session s-rich" });
      await expect(view).toBeInViewport({ ratio: 1 });
      await view.click();
      await expect(page.getByRole("region", { name: "Session detail" })).toBeVisible();
      expect(await overflow(page)).toBe(0);
    });

    test("jobs: a job's details open inside the table and stay within the page", async ({ page }) => {
      await page.goto(`${edge.url}/app/jobs`);
      await page.getByRole("button", { name: "Show details of job job-history-1" }).click();
      await expect(page.getByRole("link", { name: "Outputs and logs" })).toBeVisible();
      await expect(page.getByText("step align exited with code 2")).toBeVisible();
      expect(await overflow(page)).toBe(0);
    });

    test("jobs: an opened job is read without scrolling the table sideways", async ({ page }) => {
      await page.goto(`${edge.url}/app/jobs`);
      await page.getByRole("button", { name: "Show details of job job-history-1" }).click();
      const detail = page.getByRole("region", { name: "Details of job job-history-1" });
      await expect(detail.getByText("step align exited with code 2")).toBeVisible();
      for (const term of ["Type", "Site", "Created", "Updated"]) {
        await expect(detail.getByRole("term").filter({ hasText: term })).toBeInViewport({ ratio: 1 });
      }
      await expect(detail.getByRole("heading", { name: "Attempts" })).toBeInViewport({ ratio: 1 });
      const box = (await detail.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
      // The detail stays where it is while the table is scrolled to its last column.
      await page.locator("main .r4-table-wrap").first().evaluate((wrap) => { wrap.scrollLeft = wrap.scrollWidth; });
      await expect(detail.getByRole("term").filter({ hasText: "Updated" })).toBeInViewport({ ratio: 1 });
      expect(await overflow(page)).toBe(0);
    });
  });
}

test.describe("at 1440 px", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("from a job to its run: details by keyboard, then its outputs under the deployed path", async ({ page }) => {
    await page.goto(`${edge.url}/app/jobs`);
    await expect(page.getByRole("heading", { name: "Jobs", level: 1 })).toBeVisible();
    await expect(page.getByText("Work the platform is running or has run for you.")).toBeVisible();
    // One word per stage, and the job type in words.
    await expect(page.getByRole("row", { name: /job-history-1/ })).toContainText("workflow step");
    await expect(page.getByRole("row", { name: /job-history-1/ })).toContainText("failed");
    await expect(page.getByRole("row", { name: /job-import-07/ })).toContainText("stopped");

    const toggle = page.getByRole("button", { name: "Show details of job job-history-1" });
    await toggle.focus();
    await page.keyboard.press("Enter");
    const detail = page.getByRole("region", { name: "Details of job job-history-1" });
    await expect(detail).toContainText("Run wf-history-1");
    await expect(detail).toContainText("step align exited with code 2");
    const link = detail.getByRole("link", { name: "Outputs and logs" });
    await expect(link).toHaveAttribute("href", "/app/media?execution=wf-history-1");

    await link.click();
    await expect(page).toHaveURL(`${edge.url}/app/media?execution=wf-history-1`);
    await expect(page.getByLabel("Run id")).toHaveValue("wf-history-1");
    await expect(page.getByText("No outputs for this run.")).toBeVisible();
    // The run's row names its job: the same thing under its other identifier.
    await expect(page.getByRole("button", { name: "Review recent run wf-history-1" }))
      .toContainText("job job-history-1");
  });

  test("a job without a run says so; attempts that cannot be read are a failure with Retry", async ({ page }) => {
    await page.goto(`${edge.url}/app/jobs`);
    await page.getByRole("button", { name: "Show details of job job-import-07" }).click();
    const detail = page.getByRole("region", { name: "Details of job job-import-07" });
    await expect(detail).toContainText("This job has no workflow run; logs are not available in this console.");
    await expect(detail.getByRole("alert")).toContainText(
      "The attempts of this job could not be loaded: not found (404).",
    );
    await expect(detail.getByRole("button", { name: "Retry" })).toBeVisible();
    await expect(detail.getByRole("link")).toHaveCount(0);
  });

  test("a proxy's error page is never printed: one sentence, and Retry loads the list", async ({ page }) => {
    const html = "<html><head><title>502 Bad Gateway</title></head><body><center><h1>502 Bad Gateway</h1></center><hr><center>nginx</center></body></html>";
    for (const route of ["**/gw/knowledge/graph*", "**/gw/jobs*"]) {
      await page.route(route, (request) => request.fulfill({ status: 502, contentType: "text/html", body: html }));
    }

    await page.goto(`${edge.url}/app/graph`);
    const graphAlert = page.getByRole("main").getByRole("alert");
    await expect(graphAlert).toHaveCount(1);
    await expect(graphAlert).toContainText(
      "The knowledge graph could not be loaded: the server is unreachable (502).",
    );
    await expect(page.getByRole("main")).not.toContainText("<html>");
    await expect(page.getByRole("main")).not.toContainText("nginx");
    await expect(graphAlert.getByRole("button", { name: "Retry" })).toBeVisible();

    await page.goto(`${edge.url}/app/jobs`);
    const alert = page.getByRole("main").getByRole("alert");
    await expect(alert).toContainText("The jobs could not be loaded: the server is unreachable (502).");
    await expect(page.getByRole("main")).not.toContainText("/gw/jobs");
    await page.unroute("**/gw/jobs*");
    await alert.getByRole("button", { name: "Retry" }).click();
    await expect(page.getByRole("button", { name: "Show details of job job-history-1" })).toBeVisible();
    await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
  });

  const PROXY_PAGE = "<html><head><title>502 Bad Gateway</title></head><body><center><h1>502 Bad Gateway</h1></center><hr><center>nginx</center></body></html>";
  const LISTS = [
    { name: "jobs", route: "**/gw/jobs*", what: "The jobs" },
    { name: "models", route: "**/gw/models*", what: "The models" },
    { name: "endpoints", route: "**/gw/endpoints*", what: "The endpoints" },
    { name: "assets", route: "**/gw/assets/*", what: "The assets" },
    { name: "publications", route: "**/gw/artifacts*", what: "The publications" },
    { name: "sessions", route: "**/gw/companion/sessions*", what: "The sessions" },
    { name: "graph", route: "**/gw/knowledge/graph*", what: "The knowledge graph" },
  ];

  for (const list of LISTS) {
    test(`${list.name}: Retry by keyboard that fails again keeps focus on Retry; the answer takes it into the page`, async ({ page }) => {
      let held: (() => void) | null = null;
      let asked = 0;
      await page.route(list.route, async (request) => {
        asked += 1;
        // The second ask waits, so the page is seen while it is asking.
        if (asked === 2) await new Promise<void>((release) => { held = release; });
        await request.fulfill({ status: 502, contentType: "text/html", body: PROXY_PAGE });
      });

      await page.goto(`${edge.url}/app/${list.name}`);
      const alert = page.getByRole("main").getByRole("alert");
      await expect(alert).toContainText(`${list.what} could not be loaded: the server is unreachable (502).`);
      // Neither the proxy's page, nor the route, nor the client's own transport wording.
      await expect(alert).not.toContainText("/gw/");
      await expect(alert).not.toContainText("request failed");
      await expect(alert).not.toContainText("Bad Gateway");
      await expect(alert.getByText("Details")).toHaveCount(0);

      const retry = alert.getByRole("button", { name: "Retry", exact: true });
      await retry.focus();
      await page.keyboard.press("Enter");
      const busy = alert.getByRole("button", { name: "Retrying…" });
      await expect(busy).toBeFocused();
      await expect(busy).toHaveAttribute("aria-disabled", "true");
      await page.keyboard.press("Enter"); // by habit: nothing is asked twice
      expect(asked).toBe(2);
      held!();
      await expect(retry).toBeFocused();
      expect(asked).toBe(2);

      // The answer: the box leaves, and focus is in the page, not back at the top.
      await page.unroute(list.route);
      await page.keyboard.press("Enter");
      await expect(alert).toHaveCount(0);
      await expect(page.getByRole("main")).toBeFocused();
    });
  }

  test("a job's attempts: Retry that fails again keeps focus; the answer leaves it in the job's details", async ({ page }) => {
    await page.goto(`${edge.url}/app/jobs`);
    await page.getByRole("button", { name: "Show details of job job-import-07" }).click();
    const detail = page.getByRole("region", { name: "Details of job job-import-07" });
    const retry = detail.getByRole("alert").getByRole("button", { name: "Retry", exact: true });
    await retry.focus();
    await page.keyboard.press("Enter");
    await expect(detail.getByRole("alert")).toContainText("could not be loaded: not found (404).");
    await expect(retry).toBeFocused();

    await page.route("**/gw/jobs/job-import-07", (request) => request.fulfill({
      status: 200, contentType: "application/json", body: JSON.stringify({ ...JOBS[2], attempts: [] }),
    }));
    await page.keyboard.press("Enter");
    await expect(detail).toContainText("No attempt has started yet.");
    await expect(detail).toBeFocused();
  });

  test("assets: a registered thing that is active is not called running", async ({ page }) => {
    await page.goto(`${edge.url}/app/assets`);
    const row = page.getByRole("row", { name: /lane_two_step_alignment/ });
    await expect(row).toContainText("active");
    await expect(row).not.toContainText("running");
    await expect(page.getByRole("row", { name: /model:kimi/ })).toContainText("ready");
  });

  test("sessions: words for labels, dates with their zone, one word per stage", async ({ page }) => {
    await page.goto(`${edge.url}/app/sessions`);
    await expect(page.getByRole("columnheader", { name: "Status" })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "State" })).toHaveCount(0);
    const row = page.getByRole("row", { name: /s-rich/ });
    await expect(row).toContainText("running");
    await expect(row).toContainText(/2026-12-30 \d\d:\d\d \S+/);
    await expect(page.getByRole("main")).not.toContainText("1798595513");

    await page.getByRole("button", { name: "View session s-rich" }).click();
    const detail = page.getByRole("region", { name: "Session detail" });
    await expect(detail.locator("dl").first().locator("dt")).toHaveText([
      "Name", "Session ID", "Status", "Site", "Updated", "Revision",
    ]);
    await expect(detail).not.toContainText("updated_at");
    await detail.getByText("Other fields").click();
    await expect(detail).toContainText("message_count");
  });

  test("archiving a session asks once, says what happens, and closes the detail after", async ({ page }) => {
    let nativeDialogs = 0;
    page.on("dialog", (dialog) => { nativeDialogs += 1; void dialog.dismiss(); });
    const archives: string[] = [];
    page.on("request", (request) => {
      if (request.url().endsWith("/archive")) archives.push(request.method());
    });

    await page.goto(`${edge.url}/app/sessions`);
    await page.getByRole("button", { name: "View session s-rich" }).click();
    const open = page.getByRole("button", { name: "Archive session" });
    await open.click();

    const question = page.getByRole("alertdialog");
    await expect(question).toHaveAccessibleName('Archive session "Fit all stations" (s-rich)?');
    await expect(question).toContainText("it can no longer be continued, and this console cannot restore it");
    await expect(question).toContainText("Its history is kept on the server.");
    const cancel = question.getByRole("button", { name: "Cancel" });
    await expect(cancel).toBeFocused();

    // Tab stays inside the question; Escape refuses and gives focus back.
    await page.keyboard.press("Tab");
    await expect(question.getByRole("button", { name: "Archive session" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(cancel).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(question).toHaveCount(0);
    await expect(open).toBeFocused();
    expect(archives).toEqual([]);

    await open.click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Archive session" }).click();
    const notice = page.getByText('Session "Fit all stations" (s-rich) archived.');
    await expect(notice).toBeFocused();
    await expect(page.getByRole("region", { name: "Session detail" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Archive session" })).toHaveCount(0);
    expect(archives).toEqual(["POST"]);
    expect(nativeDialogs).toBe(0);
  });
});
