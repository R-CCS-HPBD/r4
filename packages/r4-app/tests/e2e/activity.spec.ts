/**
 * The Thread and the Activity panel in a real browser (UX review
 * 2026-12-30: web-next-rubric-06, -07, -19, -20, -21, -23). Hermetic: every
 * `/auth` and `/gw` request is answered here; nothing reaches a backend.
 */

import { type Page, expect, test } from "@playwright/test";

import { BUILT_APP_URL } from "../../playwright.config";

test.use({ baseURL: BUILT_APP_URL });

const SID = "s1";
const T0 = Date.UTC(2026, 11, 30, 9, 0, 0);

const PROSE =
  "The fit ran on 39 stations with the ak135 model. The residuals are centred and narrow; " +
  "two stations stand out and are listed below with the reason each one was flagged for a second look.\n\n" +
  "1. ST17 has only four picks, so its rms is not reliable and it should be re-picked by hand.\n" +
  "2. The other stations stay below 0.3 s, which is inside the tolerance agreed for this catalogue.\n\n" +
  "```python\nrun(\"data/picks.csv\", model=\"ak135\", stations=all_stations, tolerance=0.3, report=\"fit_out/report.md\")\n```\n";

/** What the file_write call wrote: tall enough to push the file's row out
 * of a Thread that does not scroll it back. */
const REPORT = ["# Report body", ...Array.from({ length: 12 }, (_, n) => `station ST${n + 1}: rms 0.2 s`)].join("\n");

/** `waiting`: one more Task, a sub-agent that waits for an approval and
 * whose own Thread is longer than a small screen. */
function ops(waiting = false): Record<string, unknown>[] {
  const list: Record<string, unknown>[] = [];
  const op = (name: string, fields: Record<string, unknown>) =>
    list.push({ v: 1, sid: SID, seq: list.length + 1, at: T0 + list.length, op: name, ...fields });
  const session = {
    id: SID,
    project: "demo",
    title: "Residual fit over all stations",
    venue: "local",
    model: "test-model",
    mode: "chat",
    state: "idle",
    ctxPct: 0,
    detail: "full",
  };
  op("session.snapshot", { session, turns: [], tasks: [], asks: [], artifacts: [] });
  for (const n of [1, 2, 3, 4, 5, 6]) {
    const turn = `t${n}`;
    op("turn.open", { turn: { id: turn, user: `Fit the residuals for all stations and tell me which ones need a second look (${n})` } });
    op("block.add", { block: { id: `${turn}:b1`, turnId: turn, kind: "text", state: "ok", startedAt: T0, summary: "", body: PROSE } });
    if (n === 6) {
      const block = (id: string, kind: string, fields: Record<string, unknown>) =>
        op("block.add", { block: { id: `${turn}:${id}`, turnId: turn, kind, state: "ok", startedAt: T0, summary: id, ...fields } });
      block("write", "tool", { tool: { name: "file_write", primaryArg: "fit_out/report.md", args: "path: fit_out/report.md" }, body: REPORT });
      op("artifact.add", { artifact: { id: "f1", kind: "file", title: "fit_out/report.md", ref: "fit_out/report.md" } });
      block("file", "artifact", { ref: { artifactId: "f1" } });
    }
    op("turn.close", { turnId: turn, status: "done" });
  }
  const task = (fields: Record<string, unknown>) => op("task.upsert", { task: { steerable: false, ...fields } });
  task({ id: "workflow:exec-7", kind: "workflow", title: "steplane_two_step_fixture", state: "running", progress: { n: 1, m: 3 }, startedAt: T0 - 301_000, external: { runId: "exec-7" } });
  task({ id: "agent:a2", kind: "agent", title: "reviewer", state: "failed", startedAt: T0 - 200_000, endedAt: T0 - 150_000, activity: "timeout after 120s while reading the residual table of every station" });
  task({ id: "agent:a3", kind: "agent", title: "check the fit residuals", state: "done", startedAt: T0 - 100_000, endedAt: T0 - 59_000, activity: "residuals look gaussian" });
  if (waiting) {
    task({ id: "agent:a4", kind: "agent", title: "explorer", state: "running", startedAt: T0 - 20_000 });
    op("turn.open", { turn: { id: "a4:t1", user: "list the input files", taskId: "agent:a4" } });
    const tool = { name: "shell_exec", primaryArg: "ls data/", args: "ls data/", resultSize: "2 lines" };
    op("block.add", { block: { id: "a4:t1:tool", turnId: "a4:t1", kind: "tool", state: "ok", startedAt: T0, summary: "", tool, body: "picks.csv\nstations.csv" } });
    op("block.add", { block: { id: "a4:t1:b1", turnId: "a4:t1", kind: "text", state: "ok", startedAt: T0, summary: "", body: PROSE } });
    const options = [
      { id: "once", label: "Yes, once" },
      { id: "reject", label: "No" },
    ];
    op("ask.open", { ask: { id: "ask1", kind: "approval", prompt: "Run shell command: ls data/", options, allowNote: true, taskId: "agent:a4" } });
  }
  return list;
}

async function serve(page: Page, waiting = false): Promise<void> {
  await page.clock.install({ time: T0 + 5_000 });
  const session = {
    user_id: "u-17",
    email: "ada@example.org",
    is_admin: false,
    project_id: "p-alpha",
    project_memberships: ["p-alpha"],
    membership_mode: "token",
    expires_at: null,
  };
  await page.route("**/auth/**", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(session) }));
  await page.route("**/gw/**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith(`/sessions/${SID}/events`)) {
      const body = `retry: 3600000\n\n${ops(waiting).map((op) => `data: ${JSON.stringify(op)}\n\n`).join("")}`;
      return route.fulfill({ status: 200, contentType: "text/event-stream", body });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ snapshots: [], count: 0 }) });
  });
}

/** The text nodes of `selector`'s elements that end right of their box (or
 * of the window): text nobody can read and nobody can scroll to. */
function clipped(page: Page, selector: string): Promise<string[]> {
  return page.evaluate((boxes) => {
    const found: string[] = [];
    for (const box of document.querySelectorAll(boxes)) {
      const rect = box.getBoundingClientRect();
      const right = Math.min(rect.left + box.clientLeft + box.clientWidth, window.innerWidth);
      const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if ((node.textContent ?? "").trim() === "") continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        const text = range.getBoundingClientRect();
        if (text.width > 0 && text.right > right + 0.5) found.push(`${node.textContent} (ends ${Math.round(text.right)}, box ${Math.round(right)})`);
      }
    }
    return found;
  }, selector);
}

for (const [width, height] of [[375, 812], [768, 1024], [1440, 900]] as const) {
  test(`the Thread and the Activity panel fit and can be left at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await serve(page);
    await page.goto(`/app/next/s/${SID}`);
    const thread = page.getByRole("region", { name: "Conversation" });
    await expect(thread.getByText("(6)")).toBeVisible();

    // Every line the agent wrote is inside the Thread (rubric-07).
    expect(await thread.locator("[data-row]").count()).toBeGreaterThan(20);
    await expect.poll(() => clipped(page, ".r4-app-thread")).toEqual([]);

    // The Thread is at its newest row (rubric-23).
    const gap = await thread.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
    expect(await thread.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    expect(gap).toBeLessThanOrEqual(24);
    await expect(thread.locator("[data-row]").last()).toBeInViewport();

    // Activity: results and durations stay inside the panel (rubric-19).
    const composer = page.locator("textarea.r4-composer-input");
    await expect(composer).toBeVisible();
    await page.getByRole("button", { name: "Activity", exact: true }).click();
    const panel = page.getByRole("complementary", { name: "Activity" });
    const tree = panel.getByRole("tree", { name: "Tasks" });
    await expect(tree.getByRole("treeitem").first()).toBeVisible();
    await expect.poll(() => clipped(page, ".r4-tasks, .r4-app-thread")).toEqual([]);
    const rows = await tree.getByRole("treeitem").allInnerTexts();
    expect(rows.some((row) => /5m\d\ds/.test(row)), rows.join(" | ")).toBe(true);

    // A filter typed by accident is cleared by Escape, not kept (rubric-21).
    await tree.focus();
    await page.keyboard.type("rev");
    await expect(tree.getByRole("treeitem")).toHaveCount(1);
    await expect(panel.getByRole("button", { name: "Clear filter" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(tree.getByRole("treeitem")).toHaveCount(3);
    await expect(panel).toBeVisible();

    // A Task with nothing recorded says so and leads to the run (rubric-20).
    await tree.locator(`[data-key="task:${SID}:workflow:exec-7"]`).click();
    const task = panel.getByRole("region", { name: "Task thread" });
    await expect(task.getByText("Nothing recorded for this step yet.")).toBeVisible();
    await expect(task.getByText("Run exec-7")).toBeVisible();
    await expect(task.getByRole("button", { name: "Open run and outputs" })).toBeVisible();
    await expect.poll(() => clipped(page, ".r4-tasks, .r4-app-thread")).toEqual([]);

    // The panel can be left: the composer is back and has the focus' way in (rubric-06).
    const narrow = width <= 896;
    await expect(composer).toBeVisible({ visible: !narrow });
    const close = panel.getByRole("button", { name: narrow ? "Back to conversation" : "Close activity" });
    await expect(close).toBeVisible();
    await close.click();
    await expect(panel).toHaveCount(0);
    await expect(composer).toBeVisible();
    await expect(page.getByRole("button", { name: "Activity", exact: true })).toBeFocused();
    await expect(page).toHaveURL(new RegExp(`/app/next/s/${SID}$`));

    // And by Escape.
    await page.getByRole("button", { name: "Activity", exact: true }).click();
    await expect(panel).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(composer).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
  });
}

test("narrow: the session breadcrumb of a Task brings the conversation back", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await serve(page);
  await page.goto(`/app/next/s/${SID}/t/agent%3Aa3`);
  const panel = page.getByRole("complementary", { name: "Activity" });
  await expect(panel).toBeVisible();
  const composer = page.locator("textarea.r4-composer-input");
  await expect(composer).toBeHidden();
  await panel.getByRole("navigation", { name: "Breadcrumb" }).getByRole("button", { name: "Residual fit over all stations" }).click();
  await expect(panel).toHaveCount(0);
  await expect(composer).toBeVisible();
});

test("narrow: Escape closes the panel when no control has the focus", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await serve(page);
  await page.goto(`/app/next/s/${SID}/t/agent%3Aa3`);
  const panel = page.getByRole("complementary", { name: "Activity" });
  const composer = page.locator("textarea.r4-composer-input");
  // A deep link: the page itself has the focus.
  await expect(panel.getByText("Nothing recorded for this step yet.")).toBeVisible();
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(composer).toBeVisible();

  // Back to the Task, then a click on its text.
  await page.goBack();
  await expect(panel).toBeVisible();
  await panel.getByText("Nothing recorded for this step yet.").click();
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(composer).toBeVisible();
});

/** How far (px) the focused element reaches past the end of the Thread
 * that scrolls it; 0 or less when it is inside. */
function outside(page: Page): Promise<number> {
  return page.evaluate(() => {
    const active = document.activeElement as HTMLElement;
    const scroller = active.closest(".r4-app-thread") as HTMLElement;
    const box = scroller.getBoundingClientRect();
    const row = active.getBoundingClientRect();
    return Math.max(row.bottom - box.bottom, box.top - row.top);
  });
}

test("narrow: Escape on the page closes the drawer that lies over the panel, not the panel", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await serve(page);
  await page.goto(`/app/next/s/${SID}/t/agent%3Aa3`);
  const panel = page.getByRole("complementary", { name: "Activity" });
  await expect(panel).toBeVisible();
  await page.getByRole("button", { name: "Menu", exact: true }).click();
  const drawer = page.getByRole("complementary", { name: "Workspace" });
  await expect(drawer).toBeVisible();
  // A click on the drawer's own ground: no control has the focus.
  const ground = await drawer.boundingBox();
  await drawer.click({ position: { x: 12, y: (ground?.height ?? 0) - 12 } });
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await expect(panel).toBeVisible();
  await expect(page).toHaveURL(/\/t\/agent%3Aa3$/);
  // Now the panel is on top: the next Escape closes it.
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
});

for (const width of [375, 1440]) {
  test(`a file row opened by key keeps the focus at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 812 });
    await serve(page);
    await page.goto(`/app/next/s/${SID}`);
    const thread = page.getByRole("region", { name: "Conversation" });
    const file = thread.locator('[data-id="t6:file"]');
    await expect(file).toHaveAttribute("role", "button");
    const focused = () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.id ?? document.activeElement?.tagName);
    await file.focus();
    await page.keyboard.press("Enter");
    await expect(thread.getByText("# Report body")).toBeVisible();
    await expect.poll(focused).toBe("t6:file");
    // The content opened above the row: the row is still on screen, so the
    // next press acts on something the user sees.
    await expect.poll(() => outside(page)).toBeLessThanOrEqual(0.5);
    await page.keyboard.press("Enter");
    await expect(thread.getByText("# Report body")).toHaveCount(0);
    await expect.poll(focused).toBe("t6:file");
  });
}

test("a Task that waits for an answer: no 'nothing recorded', and the way back stays in view of a long Thread", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 560 });
  await serve(page, true);
  await page.goto(`/app/next/s/${SID}/t/agent%3Aa4`);
  const task = page.getByRole("complementary", { name: "Activity" }).getByRole("region", { name: "Task thread" });
  await expect(task.getByRole("group", { name: /Run shell command/ })).toBeVisible();
  await expect(task.getByText("Nothing recorded for this step yet.")).toHaveCount(0);
  // The Thread is longer than its box and opened at its end: the head
  // stayed at the top, so the breadcrumb is not scrolled away.
  await expect.poll(() => task.evaluate((section) => section.scrollHeight > section.clientHeight && section.scrollTop > 0)).toBe(true);
  const crumb = task.getByRole("navigation", { name: "Breadcrumb" }).getByRole("button", { name: "Residual fit over all stations" });
  await expect(crumb).toBeInViewport({ ratio: 1 });
  const head = () =>
    task.evaluate((section) => {
      const box = section.getBoundingClientRect();
      const rect = (section.querySelector(".r4-app-thread-head") as HTMLElement).getBoundingClientRect();
      return { above: box.top - rect.top, bottom: rect.bottom };
    });
  expect(Math.abs((await head()).above)).toBeLessThanOrEqual(0.5);

  // A row above brought into view by its nearest edge (what the Thread
  // does for a row that gets the focus back, and the browser for a find or
  // a link) stops below the head, not under it.
  const row = task.locator('[data-id="a4:t1:tool"]');
  await expect(row).toHaveAttribute("role", "button");
  expect(await row.evaluate((element) => element.getBoundingClientRect().bottom)).toBeLessThan((await head()).bottom);
  await row.evaluate((element) => {
    element.scrollIntoView({ block: "nearest" });
    element.focus({ preventScroll: true });
  });
  await expect(row).toBeFocused();
  const top = await row.evaluate((element) => element.getBoundingClientRect().top);
  expect(top).toBeGreaterThanOrEqual((await head()).bottom - 0.5);
  await expect(row).toBeInViewport({ ratio: 1 });
});
