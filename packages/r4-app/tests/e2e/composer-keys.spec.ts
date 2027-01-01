/**
 * The message box, the page's keys and the focus in a real browser (UX
 * review 2026-12-30: web-next-persona-03, -09, -16, web-next-rubric-05,
 * -22, -36, -37). Hermetic: every `/auth` and `/gw` request is answered
 * here; nothing reaches a backend.
 */

import { type Page, expect, test } from "@playwright/test";

import { BUILT_APP_URL } from "../../playwright.config";

test.use({ baseURL: BUILT_APP_URL });

const T0 = Date.UTC(2026, 11, 30, 9, 0, 0);

interface Served {
  posts: { url: string; body: unknown }[];
  /** Sessions the page created with New chat. */
  created: string[];
}

function ops(sid: string, running: boolean): Record<string, unknown>[] {
  const list: Record<string, unknown>[] = [];
  const op = (name: string, fields: Record<string, unknown>) =>
    list.push({ v: 1, sid, seq: list.length + 1, at: T0 + list.length, op: name, ...fields });
  const session = { id: sid, project: "demo", title: sid === "s1" ? "Fit all stations" : "", venue: "local", model: "test-model", mode: "chat", state: running ? "running" : "idle", ctxPct: 0, detail: "full" };
  op("session.snapshot", { session, turns: [], tasks: [], asks: [], artifacts: [] });
  if (!running) return list;
  op("turn.open", { turn: { id: "t1", user: "run the fit for all stations" } });
  op("block.add", { block: { id: "t1:b1", turnId: "t1", kind: "text", state: "running", startedAt: T0, summary: "", body: "Reading the picks" } });
  return list;
}

/** How long the server takes: to create a session, to start a stream. */
interface Slow {
  createMs?: number;
  eventsMs?: number;
  /** How many of the first New chat requests are answered 500. */
  createFails?: number;
}

function after(ms: number | undefined): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms ?? 0));
}

/** Is this New chat request one of the first `createFails`? */
function refuses(served: Served, slow: Slow): boolean {
  const asked = served.posts.filter((post) => post.url.endsWith("/companion/sessions")).length;
  return asked <= (slow.createFails ?? 0);
}

/** Serve one listed session `s1` (a turn runs in it when `running`) and
 * every session New chat creates (`s-new-1`, `s-new-2`, …). */
async function serve(page: Page, running = false, slow: Slow = {}): Promise<Served> {
  const served: Served = { posts: [], created: [] };
  const session = {
    user_id: "u-17",
    email: "ada@example.org",
    is_admin: false,
    project_id: "p-alpha",
    project_memberships: ["p-alpha"],
    membership_mode: "token",
    expires_at: null,
  };
  const rows = () => ["s1", ...served.created].map((sid, index) => ({
    session_id: sid,
    name: sid === "s1" ? "Fit all stations" : "",
    state: "idle",
    venue: "local",
    updated_at: Math.floor(T0 / 1000) - index,
  }));
  await page.route("**/auth/**", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(session) }));
  await page.route("**/gw/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "POST") {
      served.posts.push({ url: url.pathname, body: request.postDataJSON() });
      if (!url.pathname.endsWith("/companion/sessions")) return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
      await after(slow.createMs);
      if (refuses(served, slow)) return route.fulfill({ status: 500, contentType: "application/json", body: '{"detail":"boom"}' });
      const sid = `s-new-${served.created.length + 1}`;
      served.created.push(sid);
      return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ session_id: sid, name: "" }) });
    }
    const sid = /\/sessions\/([^/]+)\/events$/.exec(url.pathname)?.[1];
    if (sid !== undefined) {
      await after(slow.eventsMs);
      const body = `retry: 3600000\n\n${ops(sid, running && sid === "s1").map((op) => `data: ${JSON.stringify(op)}\n\n`).join("")}`;
      return route.fulfill({ status: 200, contentType: "text/event-stream", body });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ snapshots: rows(), count: rows().length }) });
  });
  return served;
}

function sent(served: Served, suffix: string): unknown[] {
  return served.posts.filter((post) => post.url.endsWith(suffix)).map((post) => post.body);
}

test("New chat by the keyboard: what is typed next lands in the message box and starts no second chat (web-next-persona-03)", async ({ page }) => {
  const served = await serve(page);
  await page.goto("/app/next/");
  const newChat = page.locator(".r4-app-sidebar").getByRole("button", { name: "New conversation" });
  await newChat.focus();
  await page.keyboard.press("Enter");
  const box = page.getByRole("textbox", { name: "Message" });
  await expect(box).toBeFocused();
  await page.keyboard.type("Compare residuals for ST01 and ST17");
  await expect(box).toHaveValue("Compare residuals for ST01 and ST17");
  expect(served.created).toEqual(["s-new-1"]);
  await expect(page).toHaveURL(/\/s\/s-new-1$/);
});

test("opening a conversation with Enter on its row puts the caret in the message box", async ({ page }) => {
  await serve(page);
  await page.goto("/app/next/");
  await page.locator('button[data-sid="s1"]').focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("textbox", { name: "Message" })).toBeFocused();
});

const SENTENCE = "Compare residuals for ST01 and ST17";

test("New chat while the server takes a second: one chat, and the sentence typed meanwhile is whole in the message box (web-next-persona-03)", async ({ page }) => {
  const served = await serve(page, false, { createMs: 1000, eventsMs: 300 });
  await page.goto("/app/next/");
  const newChat = page.locator(".r4-app-sidebar").getByRole("button", { name: "New conversation" });
  await newChat.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".r4-app-sidebar .r4-app-new")).toHaveAttribute("aria-busy", "true");
  // Typed while the session does not exist yet: each Space used to start another chat.
  await page.keyboard.type(SENTENCE, { delay: 40 });
  const box = page.getByRole("textbox", { name: "Message" });
  await expect(box).toHaveValue(SENTENCE);
  await expect(box).toBeFocused();
  expect(served.created).toEqual(["s-new-1"]);
  await expect(page).toHaveURL(/\/s\/s-new-1$/);
  await expect(page.locator(".r4-app-sidebar .r4-app-new")).toHaveText("New conversation");
  // The message box is the browser's own again.
  await page.keyboard.type(" now");
  await expect(box).toHaveValue(`${SENTENCE} now`);
});

test("New chat pressed three times while the server is asked starts one chat", async ({ page }) => {
  const served = await serve(page, false, { createMs: 600 });
  await page.goto("/app/next/");
  const newChat = page.locator(".r4-app-sidebar .r4-app-new");
  await newChat.click();
  await newChat.click();
  await page.locator(".r4-app-sidebar .r4-app-new").click();
  await expect(page.getByRole("textbox", { name: "Message" })).toBeFocused();
  await expect(page.getByRole("textbox", { name: "Message" })).toHaveValue("");
  expect(served.created).toEqual(["s-new-1"]);
});

test("a conversation opened with Enter on its row while its stream takes a second: what is typed is whole in the message box", async ({ page }) => {
  await serve(page, false, { eventsMs: 1000 });
  await page.goto("/app/next/");
  await page.locator('button[data-sid="s1"]').focus();
  await page.keyboard.press("Enter");
  await page.keyboard.type("hello there friend", { delay: 40 });
  const box = page.getByRole("textbox", { name: "Message" });
  await expect(box).toHaveValue("hello there friend");
  await expect(box).toBeFocused();
});

test("typed at once after Enter, with a server that answers at once: the first characters are not lost", async ({ page }) => {
  const served = await serve(page);
  await page.goto("/app/next/");
  await page.locator(".r4-app-sidebar .r4-app-new").focus();
  await page.keyboard.press("Enter");
  await page.keyboard.type(SENTENCE, { delay: 15 });
  const box = page.getByRole("textbox", { name: "Message" });
  await expect(box).toHaveValue(SENTENCE);
  expect(served.created).toEqual(["s-new-1"]);
  await page.locator('button[data-sid="s1"]').focus();
  await page.keyboard.press("Enter");
  await page.keyboard.type("hello there friend", { delay: 15 });
  await expect(box).toHaveValue("hello there friend");
});

const KEPT = ".r4-app-kept";

test("New chat fails while the user types in the message box: the text is shown while the server is asked and is in the box after (D3)", async ({ page }) => {
  const served = await serve(page, false, { createMs: 1000, createFails: 1 });
  await page.goto("/app/next/s/s1");
  const box = page.getByRole("textbox", { name: "Message" });
  await box.click();
  await page.keyboard.type("/new");
  await page.keyboard.press("Enter");
  await expect(page.locator(".r4-app-sidebar .r4-app-new")).toHaveAttribute("aria-busy", "true");
  await page.keyboard.type("important text typed meanwhile", { delay: 20 });
  await expect(page.locator(`${KEPT} .r4-app-kept-text`)).toHaveText("important text typed meanwhile");
  await expect(page.locator(KEPT)).toBeInViewport();
  await expect(page.locator(".r4-app-sidebar-error")).not.toBeEmpty();
  await expect(box).toHaveValue("important text typed meanwhile");
  await expect(box).toBeFocused();
  await expect(page.locator(KEPT)).toHaveAttribute("data-shown", "false");
  expect(served.created).toEqual([]);
});

test("New chat fails on the home page: the sentence is kept and is in the chat the next New chat opens; a correction typed while it loads is applied (D3)", async ({ page }) => {
  const served = await serve(page, false, { createMs: 600, eventsMs: 1200, createFails: 1 });
  await page.goto("/app/next/");
  const newChat = page.locator(".r4-app-sidebar .r4-app-new");
  await newChat.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.type(SENTENCE, { delay: 10 });
  await expect(page.locator(".r4-app-sidebar-error")).not.toBeEmpty();
  await expect(page.locator(`${KEPT} [role="status"]`)).toHaveText(/kept.*next conversation you open/);
  await expect(page.locator(`${KEPT} .r4-app-kept-text`)).toHaveText(SENTENCE);
  await newChat.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/s\/s-new-1$/);
  // The conversation is on screen, its stream is not yet.
  await page.keyboard.type(" nwo");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("ow");
  const box = page.getByRole("textbox", { name: "Message" });
  await expect(box).toHaveValue(`${SENTENCE} now`);
  await expect(box).toBeFocused();
  expect(served.created).toEqual(["s-new-1"]);
});

test.describe("on a touch screen", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 375, height: 812 } });

  test("a conversation tapped on the home page keeps the on-screen keyboard down; New chat puts the caret in the message box", async ({ page }) => {
    await serve(page);
    await page.goto("/app/next/");
    expect(await page.evaluate(() => window.matchMedia("(pointer: coarse)").matches)).toBe(true);
    await page.locator(".r4-app-menu").tap();
    await page.locator('button[data-sid="s1"]').tap();
    const box = page.getByRole("textbox", { name: "Message" });
    await expect(box).toBeEnabled();
    await expect(box).not.toBeFocused();
    await page.locator(".r4-app-menu").tap();
    await page.locator(".r4-app-sidebar .r4-app-new").tap();
    await expect(page).toHaveURL(/\/s\/s-new-1$/);
    await expect(box).toBeFocused();
  });
});

for (const [width, height] of [[375, 812], [1440, 900]] as const) {
  test(`the Keys overlay keeps Escape after a click on its heading, and the answer behind it is not stopped, at ${width}px (web-next-rubric-05)`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const served = await serve(page, true);
    await page.goto("/app/next/s/s1");
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
    const dialog = page.getByRole("dialog", { name: "Keys and commands" });
    for (let round = 0; round < 2; round += 1) {
      await page.getByRole("button", { name: "Keys" }).click();
      await dialog.getByRole("heading", { name: "Keys and commands" }).click();
      expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
      // A key of the page does nothing behind the dialog.
      await page.keyboard.press("/");
      await expect(page.getByRole("textbox", { name: "Message" })).not.toBeFocused();
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(page.locator(".r4-composer-status")).toHaveText("");
    }
    await page.waitForTimeout(300);
    expect(sent(served, "/venue/stop")).toHaveLength(0);
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
  });
}

for (const [width, height] of [[375, 812], [1440, 900]] as const) {
  test(`the message box shows how to send, and a queued message can be withdrawn, at ${width}px (web-next-persona-16, -rubric-22)`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const served = await serve(page, true);
    await page.goto("/app/next/s/s1");
    const box = page.getByRole("textbox", { name: "Message" });
    await expect(box).toBeEnabled();
    const send = page.locator(".r4-composer-send");
    await expect(send).toBeInViewport();
    await expect(send).toBeDisabled();
    await expect(send).toHaveText("Queue");
    await expect(page.locator(".r4-composer-hint")).toContainText("Enter queues");
    await box.fill("and list the stations with fewer than five picks, with their counts and their residuals");
    await send.click();
    await expect(page.locator(".r4-queued-title")).toHaveText("Queued · sent when this answer ends");
    const remove = page.getByRole("button", { name: /^Remove queued message: and list the stations/ });
    await expect(remove).toBeInViewport();
    await expect(page.getByRole("button", { name: /^Edit queued message/ })).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await remove.click();
    await expect(page.locator(".r4-queued-block")).toHaveCount(0);
    await expect(box).toBeFocused();
    expect(sent(served, "/queue")).toEqual([]);
  });
}

test("Escape, a pause of 0.6 s, Escape stops the answer; the first says so, also from the page (web-next-persona-09)", async ({ page }) => {
  const served = await serve(page, true);
  await page.goto("/app/next/s/s1");
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
  // The focus is on the page itself, as after a click on text.
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.locator(".r4-composer-status")).toHaveText("Press Esc again to stop the answer.");
  await page.waitForTimeout(600);
  expect(sent(served, "/venue/stop")).toHaveLength(0);
  await page.keyboard.press("Escape");
  await expect.poll(() => sent(served, "/venue/stop").length).toBe(1);
  await expect(page.locator(".r4-composer-status")).toHaveText("");
});

test("the keys the welcome line names work: / lists commands, ? and /help open Keys, Ctrl+K finds, and no command is sent to the model (web-next-rubric-05)", async ({ page }) => {
  const served = await serve(page);
  await page.goto("/app/next/s/s1");
  const box = page.getByRole("textbox", { name: "Message" });
  await expect(box).toBeEnabled();
  await expect(page.locator(".r4-app-thread")).toContainText("/ commands");

  // "/" on the page goes into the message box and opens the list.
  await page.keyboard.press("/");
  await expect(box).toBeFocused();
  await expect(box).toHaveValue("/");
  await expect(page.getByRole("listbox", { name: "Commands" }).getByRole("option")).toHaveCount(8);

  // A word that is no command stays in the box and is not run as /help.
  await page.keyboard.type("hel");
  await page.keyboard.press("Enter");
  await expect(page.locator(".r4-composer-status")).toContainText("Did you mean /help?");
  await expect(box).toHaveValue("/hel");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.keyboard.type("p");
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Keys and commands" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(box).toBeFocused();
  await expect(box).toHaveValue("");

  // The line under the box says what Enter does with a /word.
  await page.keyboard.type("/hel");
  await expect(page.locator(".r4-composer-hint")).toHaveText("This is not a command: Enter sends nothing · add words to send it as a message");
  await expect(page.locator(".r4-composer-send")).toBeDisabled();
  await page.keyboard.type("p");
  await expect(page.locator(".r4-composer-hint")).toHaveText("Enter runs this command · it is not sent to the assistant");
  await expect(page.locator(".r4-composer-send")).toHaveText("Run");
  await box.fill("");
  await expect(page.locator(".r4-composer-hint")).toHaveText("Enter sends · Shift+Enter new line");

  // "?" in the empty box opens the list of keys (the welcome line says so
  // where a new chat starts); after other text it is text.
  await page.keyboard.press("?");
  await expect(dialog).toBeVisible();
  await expect(box).toHaveValue("");
  await page.keyboard.press("Escape");
  await expect(box).toBeFocused();
  await page.keyboard.type("why?");
  await expect(box).toHaveValue("why?");
  await expect(dialog).toHaveCount(0);
  await box.fill("");
  await page.locator(".r4-app-thread").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("?");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();

  await page.keyboard.press("Control+k");
  await expect(page.getByRole("searchbox", { name: "Filter conversations" })).toBeFocused();
  await page.keyboard.press("Alt+t");
  await expect(page.locator(".r4-app")).toHaveAttribute("data-panel", "open");

  expect(sent(served, "/queue")).toEqual([]);
});

test("narrow: the Keys overlay fits the window, its Close stays in view, and Ctrl+K opens the drawer on the filter", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 600 });
  await serve(page);
  await page.goto("/app/next/s/s1");
  await expect(page.getByRole("textbox", { name: "Message" })).toBeEnabled();
  await page.getByRole("button", { name: "Keys" }).click();
  const dialog = page.getByRole("dialog", { name: "Keys and commands" });
  await expect(dialog.getByRole("button", { name: "Close" })).toBeInViewport();
  const fits = await dialog.evaluate((el) => {
    const box = el.getBoundingClientRect();
    return box.top >= 0 && box.left >= 0 && box.bottom <= window.innerHeight && box.right <= window.innerWidth;
  });
  expect(fits).toBe(true);
  // The list is taller than the window: Tab reaches it, and it scrolls by the keyboard.
  await page.keyboard.press("Tab");
  await expect(dialog.locator(".r4-app-keys-body")).toBeFocused();
  await page.keyboard.press("End");
  await expect(dialog.getByText("/stop")).toBeInViewport();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+k");
  await expect(page.locator(".r4-app")).toHaveAttribute("data-drawer", "open");
  await expect(page.getByRole("searchbox", { name: "Filter conversations" })).toBeFocused();
  // Escape closes the drawer: the focus goes back to where it was (the
  // Keys button), and from the message box back to it, never to the page.
  await page.keyboard.press("Escape");
  await expect(page.locator(".r4-app")).toHaveAttribute("data-drawer", "closed");
  await expect(page.getByRole("button", { name: "Keys" })).toBeFocused();
  const box = page.getByRole("textbox", { name: "Message" });
  await box.focus();
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("searchbox", { name: "Filter conversations" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(box).toBeFocused();
});

test("the first Tab stop is the skip link; the focus mark of a shell control is two clear pixels (web-next-rubric-36)", async ({ page }) => {
  await serve(page);
  await page.goto("/app/next/s/s1");
  const box = page.getByRole("textbox", { name: "Message" });
  await expect(box).toBeEnabled();
  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: "Skip to conversation" });
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport();
  await page.keyboard.press("Enter");
  await expect(box).toBeFocused();
  await expect(page).toHaveURL(/\/s\/s1$/);

  // From the top, the next stops are the shell's controls: each has the mark.
  await skip.focus();
  for (const name of ["Sign out", "Conversations", "New conversation"]) {
    const control = page.getByRole("button", { name, exact: true }).first();
    await control.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(control).toBeFocused();
    const mark = await control.evaluate((el) => {
      const style = getComputedStyle(el);
      return { style: style.outlineStyle, width: style.outlineWidth, colour: style.outlineColor, behind: getComputedStyle(document.body).backgroundColor };
    });
    expect(mark.style).toBe("solid");
    expect(mark.width).toBe("2px");
    expect(mark.colour).not.toBe(mark.behind);
  }
});

test("the model and the mode do not look like the buttons beside them (web-next-rubric-37)", async ({ page }) => {
  await serve(page);
  await page.goto("/app/next/s/s1");
  const model = page.locator('.r4-app-fact[data-fact="model"]');
  await expect(model).toHaveText("Model: test-model");
  await expect(page.locator('.r4-app-fact[data-fact="mode"]')).toHaveText("Mode: chat");
  const look = (selector: string) =>
    page.locator(selector).evaluate((el) => {
      const style = getComputedStyle(el);
      return { border: style.borderTopWidth, radius: style.borderTopLeftRadius, tag: el.tagName };
    });
  expect(await look('.r4-app-fact[data-fact="model"]')).toEqual({ border: "0px", radius: "0px", tag: "SPAN" });
  const activity = await look(".r4-app-activity");
  expect(activity.tag).toBe("BUTTON");
  expect(activity.border).toBe("1px");
  expect(activity.radius).not.toBe("0px");
});
