/**
 * The list of conversations in a real browser (UX review 2026-12-30:
 * web-next-rubric-14, -15, -16, web-next-persona-10 and -14). Hermetic:
 * every `/auth` and `/gw` request is answered here; nothing reaches a
 * backend.
 */

import { type Locator, type Page, expect, test } from "@playwright/test";

import { BUILT_APP_URL } from "../../playwright.config";

test.use({ baseURL: BUILT_APP_URL });

const T0 = Date.UTC(2026, 11, 30, 9, 0, 0);
const LONG_TITLE = "Relocation of the 2011 aftershock sequence with the three-dimensional velocity model, second attempt";

interface Listed {
  sid: string;
  name: string;
  state: string;
  /** The prompt of its open Ask, when it waits for the user. */
  ask?: string;
}

const LISTED: Listed[] = [
  { sid: "s-flow", name: "Two-step workflow run", state: "ongoing" },
  { sid: "s-ask", name: "Fit all stations", state: "ongoing", ask: "Run shell command: python src/fit.py --station all --model ak135 --output results/fit" },
  { sid: "s-q", name: "Tomography setup", state: "ongoing", ask: "Which velocity model should the inversion start from?" },
  { sid: "s-long", name: LONG_TITLE, state: "stopped" },
  { sid: "s-quota", name: "Rate limited", state: "error" },
];

function ops(row: Listed): Record<string, unknown>[] {
  const list: Record<string, unknown>[] = [];
  const op = (name: string, fields: Record<string, unknown>) =>
    list.push({ v: 1, sid: row.sid, seq: list.length + 1, at: T0 + list.length, op: name, ...fields });
  const session = { id: row.sid, project: "demo", title: row.name, venue: "local", model: "test-model", mode: "chat", state: row.state === "ongoing" ? "working" : "idle", ctxPct: 0, detail: "full" };
  op("session.snapshot", { session, turns: [], tasks: [], asks: [], artifacts: [] });
  if (row.ask === undefined) return list;
  op("turn.open", { turn: { id: "t1", user: "go on" } });
  const options = [{ id: "once", label: "Yes, once" }, { id: "reject", label: "No" }];
  op("ask.open", { ask: { id: "approval:1", kind: "approval", prompt: row.ask, options, allowNote: false } });
  return list;
}

interface Served {
  posts: string[];
  /** Sessions the page archived. */
  archived: Set<string>;
  /** Sessions whose events were asked for. */
  followed: Set<string>;
  /** Answer the list with a 500 while true. */
  listFails: boolean;
  /** As UMRS lists them: archived rows only when they are asked for. */
  hosted?: boolean;
}

async function serve(page: Page): Promise<Served> {
  const served: Served = { posts: [], archived: new Set(), followed: new Set(), listFails: false };
  const session = { user_id: "u-17", email: "ada@example.org", is_admin: false, project_id: "p-alpha", project_memberships: ["p-alpha"], membership_mode: "token", expires_at: null };
  const json = (body: unknown, status = 200) => ({ status, contentType: "application/json", body: JSON.stringify(body) });
  await page.route("**/auth/**", (route) => route.fulfill(json(session)));
  await page.route("**/gw/**", (route) => {
    const request = route.request();
    const { pathname: path, searchParams } = new URL(request.url());
    if (request.method() === "POST") {
      served.posts.push(path);
      const sid = /\/sessions\/([^/]+)\/archive$/.exec(path)?.[1];
      if (sid === undefined) return route.fulfill(json({}));
      served.archived.add(sid);
      return route.fulfill(json({ session_id: sid, archived: true }));
    }
    const sid = /\/sessions\/([^/]+)\/events$/.exec(path)?.[1];
    const row = LISTED.find((candidate) => candidate.sid === sid);
    if (sid !== undefined && row !== undefined) {
      served.followed.add(sid);
      const body = `retry: 3600000\n\n${ops(row).map((op) => `data: ${JSON.stringify(op)}\n\n`).join("")}`;
      return route.fulfill({ status: 200, contentType: "text/event-stream", body });
    }
    if (served.listFails) return route.fulfill(json({ detail: "upstream unavailable" }, 500));
    // As the local server lists them: an archived row keeps its run state
    // and carries a stamp.
    const snapshots = LISTED.map((item, index) => ({
      session_id: item.sid,
      name: item.name,
      state: item.state,
      venue: "local",
      updated_at: Math.floor(T0 / 1000) - index,
      archived_at: served.archived.has(item.sid) ? "2026-12-30T09:00:00+00:00" : "",
    }));
    const wanted = (row: { archived_at: string }) => served.hosted !== true || (row.archived_at !== "") === (searchParams.get("include_archived") === "true");
    const listed = snapshots.filter(wanted);
    return route.fulfill(json({ snapshots: listed, count: listed.length }));
  });
  return served;
}

/** The sidebar, opened as the drawer where the screen is narrow. */
async function sidebarOf(page: Page, width: number): Promise<Locator> {
  const sidebar = page.locator(".r4-app-sidebar");
  if (width < 900 && !(await sidebar.isVisible())) await page.locator(".r4-app-menu").click();
  await expect(sidebar).toBeVisible();
  return sidebar;
}

/** Every row and every Archive button lies inside the sidebar, and each
 * Archive button is what a click at its centre would hit. */
async function expectRowsInside(sidebar: Locator): Promise<void> {
  const report = await sidebar.evaluate((aside) => {
    const box = aside.getBoundingClientRect();
    const right = box.left + aside.clientWidth;
    const outside: string[] = [];
    for (const el of aside.querySelectorAll<HTMLElement>(".r4-session, .r4-session-archive, .r4-session-ask")) {
      const rect = el.getBoundingClientRect();
      if (rect.left < box.left - 0.5 || rect.right > right + 0.5) outside.push(`${el.className} ${el.textContent ?? ""} ${rect.left}..${rect.right} of ${box.left}..${right}`);
    }
    const covered: string[] = [];
    for (const el of aside.querySelectorAll<HTMLElement>(".r4-session-archive")) {
      el.scrollIntoView({ block: "nearest" });
      const rect = el.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      if (hit !== el) covered.push(el.getAttribute("aria-label") ?? "");
    }
    return { outside, covered, sideways: aside.scrollWidth > aside.clientWidth };
  });
  expect(report).toEqual({ outside: [], covered: [], sideways: false });
}

for (const [width, height] of [[1440, 900], [768, 1024], [375, 812]] as const) {
  test(`waiting conversations are marked before they are opened, and every row fits the sidebar at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const served = await serve(page);
    await page.goto("/app/next/");
    const sidebar = await sidebarOf(page, width);

    // persona-10: nothing was opened, and the two that wait are under Needs you.
    const needs = sidebar.locator('section[data-group="needs"]');
    await expect(needs.locator("h3")).toHaveText("Needs you");
    await expect(needs.locator(".r4-session-title")).toHaveText(["Fit all stations", "Tomography setup"]);
    await expect(needs.locator('[data-sid="s-ask"] .r4-session-counts')).toContainText("1 needs you");
    await expect(sidebar.locator('section[data-group="working"] .r4-session-title')).toHaveText(["Two-step workflow run"]);
    expect(new URL(page.url()).pathname).toBe("/app/next/");
    expect([...served.followed].sort()).toEqual(["s-ask", "s-flow", "s-q"]);

    // rubric-14: the rows fit; the question and a long title are cut with an ellipsis and carry their whole text.
    await expectRowsInside(sidebar);
    await expect(sidebar.locator(".r4-session-archive")).toHaveCount(LISTED.length);
    for (const cut of [needs.locator('[data-sid="s-ask"] .r4-session-question'), sidebar.locator('[data-sid="s-long"] .r4-session-title')]) {
      const facts = await cut.evaluate((el) => ({ ellipsis: getComputedStyle(el).textOverflow, cut: el.scrollWidth > el.clientWidth, title: el.getAttribute("title"), text: el.textContent }));
      expect(facts.ellipsis).toBe("ellipsis");
      expect(facts.cut).toBe(true);
      expect(facts.title).toBe(facts.text);
    }

    // The same with the waiting conversation open (where the row ran out of the sidebar).
    await sidebar.locator('[data-sid="s-ask"]').click();
    await expect(page.getByRole("group", { name: /^Approval needed/ })).toBeVisible();
    const again = await sidebarOf(page, width);
    await expect(again.locator('section[data-group="needs"] [data-sid="s-ask"]')).toHaveAttribute("aria-current", "page");
    await expectRowsInside(again);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });

  test(`Archive asks first, with the whole title, and the conversation is found again under Archived at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const served = await serve(page);
    await page.goto("/app/next/");
    const sidebar = await sidebarOf(page, width);
    const archive = sidebar.getByRole("button", { name: `Archive ${LONG_TITLE}` });

    // One click sends nothing and asks, naming the conversation in full.
    await archive.click();
    const ask = sidebar.getByRole("group", { name: `Archive “${LONG_TITLE}”?` });
    await expect(ask).toContainText(`Archive “${LONG_TITLE}”? It moves to Archived at the end of this list. It cannot be restored from this app.`);
    await expect(ask.getByRole("button", { name: "Cancel" })).toBeFocused();
    await expectRowsInside(sidebar);
    expect(served.posts).toEqual([]);

    // Enter where the focus is cancels; so does Escape, and the focus is back on Archive.
    await page.keyboard.press("Enter");
    await expect(ask).toHaveCount(0);
    await expect(archive).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(ask).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(ask).toHaveCount(0);
    await expect(archive).toBeFocused();
    await expect(sidebar).toBeVisible();
    expect(served.posts).toEqual([]);

    // Confirmed: one request, the row leaves, and a line says what was done until dismissed.
    await archive.click();
    await ask.getByRole("button", { name: "Archive", exact: true }).click();
    await expect(sidebar.locator('[data-sid="s-long"]')).toHaveCount(0);
    expect(served.posts).toEqual(["/gw/companion/sessions/s-long/archive"]);
    const notice = sidebar.locator(".r4-app-sidebar-notice");
    await expect(notice.getByRole("status")).toHaveText(`Archived “${LONG_TITLE}”. It is under Archived at the end of this list.`);
    await expect(notice.getByRole("button", { name: "Dismiss" })).toBeFocused();

    // Found again: under Archived, now and after a reload, and by the filter.
    const toggle = sidebar.getByRole("button", { name: "Archived (1)" });
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await toggle.click();
    await expect(sidebar.locator('section[data-group="archived"] [data-sid="s-long"]')).toBeVisible();
    await expectRowsInside(sidebar);
    await page.reload();
    const reloaded = await sidebarOf(page, width);
    await expect(reloaded.locator(".r4-app-sidebar-notice")).toHaveCount(0);
    await expect(reloaded.getByRole("button", { name: "Archived (1)" })).toBeVisible();
    await expect(reloaded.locator('[data-sid="s-long"]')).toHaveCount(0);
    await reloaded.getByRole("searchbox", { name: "Filter conversations" }).fill("aftershock");
    await expect(reloaded.locator('section[data-group="archived"] [data-sid="s-long"]')).toBeVisible();
    await expect(reloaded.locator('section[data-group="archived"] .r4-session-archive')).toHaveCount(0);
  });
}

test("a server whose list leaves archived conversations out: Archived is there after a reload (2027-01-01)", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const served = await serve(page);
  served.hosted = true;
  served.archived.add("s-long");
  await page.goto("/app/next/");
  const sidebar = await sidebarOf(page, 375);
  await sidebar.getByRole("button", { name: "Archived (1)" }).click();
  await expect(sidebar.locator('section[data-group="archived"] [data-sid="s-long"]')).toBeVisible();
  await expect(sidebar.locator('[data-archive-sid="s-long"]')).toHaveCount(0);
});

test("Escape closes the drawer from its button, where the focus is after opening, and from inside it (2027-01-01)", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await serve(page);
  // Two projects, so that Project is a select.
  const session = { user_id: "u-17", email: "ada@example.org", is_admin: false, project_id: "p-alpha", project_memberships: ["p-alpha", "p-beta"], membership_mode: "live", expires_at: null };
  await page.route("**/auth/session", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(session) }));
  await page.goto("/app/next/");
  const menu = page.locator(".r4-app-menu");
  const sidebar = page.locator(".r4-app-sidebar");
  for (const inside of [undefined, ".r4-app-filter", '[data-sid="s-quota"]', "select.r4-app-project"]) {
    await menu.focus();
    await page.keyboard.press("Enter");
    await expect(sidebar).toBeVisible();
    await expect(menu).toBeFocused();
    if (inside !== undefined) await page.locator(inside).focus();
    await page.keyboard.press("Escape");
    await expect(sidebar).toBeHidden();
    await expect(menu).toBeFocused();
  }
  // An open list of projects keeps its Escape: the drawer stays.
  await menu.click();
  await page.locator("select.r4-app-project").click();
  await page.keyboard.press("Escape");
  await expect(sidebar).toBeVisible();
});

test("a list that cannot be loaded says so with Retry, never 'No conversations yet'; an empty filter result says No match", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const served = await serve(page);
  served.listFails = true;
  await page.goto("/app/next/");
  const sidebar = await sidebarOf(page, 1440);
  const failed = sidebar.getByRole("alert");
  await expect(failed).toContainText("The list of conversations could not be loaded.");
  await expect(sidebar).not.toContainText("No conversations yet");
  await expect(failed.locator("details")).toContainText("upstream unavailable");
  await expect(failed.locator("details")).not.toHaveAttribute("open", "");
  served.listFails = false;
  await failed.getByRole("button", { name: "Retry" }).click();
  await expect(sidebar.locator('[data-sid="s-quota"]')).toBeVisible();
  await expect(sidebar.getByRole("alert")).toHaveCount(0);
  await sidebar.getByRole("searchbox", { name: "Filter conversations" }).fill("no such thing");
  await expect(sidebar.locator(".r4-app-empty")).toHaveText("No match");
});

test("Retry by keyboard: the focus goes to the first conversation and stays with it when it moves to Needs you", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const served = await serve(page);
  served.listFails = true;
  await page.goto("/app/next/");
  const sidebar = await sidebarOf(page, 1440);
  const retry = sidebar.getByRole("button", { name: "Retry" });
  await retry.focus();
  served.listFails = false;
  await page.keyboard.press("Enter");
  // The rows are there and the two that wait were found by the look in the background.
  await expect(sidebar.locator('section[data-group="needs"] .r4-session-title')).toHaveText(["Fit all stations", "Tomography setup"]);
  await expect(sidebar.getByRole("alert")).toHaveCount(0);
  const focused = await page.evaluate(() => ({ row: document.activeElement?.matches(".r4-app-sidebar button[data-sid]") ?? false, tag: document.activeElement?.tagName }));
  expect(focused).toEqual({ row: true, tag: "BUTTON" });
});

test("while a filter is typed the Archived heading is no toggle; a refused Archive names a step that can work", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const served = await serve(page);
  served.archived.add("s-long");
  await page.goto("/app/next/");
  const sidebar = await sidebarOf(page, 375);
  await expect(sidebar.getByRole("button", { name: "Archived (1)" })).toHaveAttribute("aria-expanded", "false");
  await sidebar.getByRole("searchbox", { name: "Filter conversations" }).fill("aftershock");
  const group = sidebar.locator('section[data-group="archived"]');
  await expect(group.locator("h3")).toHaveText("Archived (1)");
  await expect(group.getByRole("button", { name: "Archived (1)" })).toHaveCount(0);
  await expect(group.locator('[data-sid="s-long"]')).toBeVisible();
  await sidebar.getByRole("searchbox", { name: "Filter conversations" }).fill("");
  await expect(sidebar.getByRole("button", { name: "Archived (1)" })).toHaveAttribute("aria-expanded", "false");

  // The hosted server does not serve Archive yet (contracts/web/v1: planned).
  await page.route("**/archive", (route) => route.fulfill({ status: 404, contentType: "application/json", body: '{"detail":"Not Found"}' }));
  await sidebar.getByRole("button", { name: "Archive Rate limited" }).click();
  await sidebar.locator(".r4-session-ask-confirm").click();
  const error = sidebar.locator(".r4-app-sidebar-error");
  await expect(error).toContainText("This server cannot archive conversations yet");
  await expect(error).not.toContainText("Try Archive again");
  await expect(sidebar.locator('[data-sid="s-quota"]')).toBeVisible();
});

test("one name for a conversation on the first screens (web-next-persona-14)", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await serve(page);
  await page.goto("/app/next/");
  const sidebar = await sidebarOf(page, 1440);
  await expect(sidebar.getByRole("button", { name: "Conversations" })).toBeVisible();
  await expect(sidebar.getByRole("button", { name: "New conversation" })).toBeVisible();
  await expect(sidebar.getByRole("searchbox", { name: "Filter conversations" })).toBeVisible();
  const home = page.locator(".r4-app-home");
  await expect(home).toContainText("Or use New conversation at the top of the list, where your earlier conversations are too.");
  // One New conversation button in view: the list's (web-next-rubric-24).
  await expect(page.getByRole("button", { name: "New conversation" })).toHaveCount(1);
  const words = await page.locator(".r4-app-sidebar-head, .r4-app-home, .r4-app-services").allInnerTexts();
  expect(words.join(" ")).not.toMatch(/\b(session|chat)s?\b/i);
});
