/**
 * The Ask card in a real browser (UX review 2026-12-30: web-next-rubric-08,
 * -09, -10, -11 and web-next-persona-05). Hermetic: every `/auth` and
 * `/gw` request is answered here; nothing reaches a backend.
 */

import { type Locator, type Page, expect, test } from "@playwright/test";

import { BUILT_APP_URL } from "../../playwright.config";

test.use({ baseURL: BUILT_APP_URL });

const SID = "s1";
const T0 = Date.UTC(2026, 11, 30, 9, 0, 0);

const APPROVAL = {
  id: "approval:1",
  kind: "approval",
  prompt: "Run shell command: python src/fit.py --station all",
  preview: "python src/fit.py --station all",
  options: [
    { id: "once", label: "Yes, once" },
    { id: "always", label: "Yes, always for shell_exec this session" },
    { id: "reject", label: "No" },
  ],
  allowNote: false,
};

const QUESTION = {
  id: "question:1",
  kind: "question",
  prompt: "Which velocity model?",
  options: [
    { id: "1-D ak135", label: "1-D ak135" },
    { id: "3-D local", label: "3-D local" },
  ],
  allowNote: true,
};

function ops(ask: Record<string, unknown>, sid: string = SID): Record<string, unknown>[] {
  const list: Record<string, unknown>[] = [];
  const op = (name: string, fields: Record<string, unknown>) =>
    list.push({ v: 1, sid, seq: list.length + 1, at: T0 + list.length, op: name, ...fields });
  const session = { id: sid, project: "demo", title: "Fit all stations", venue: "local", model: "test-model", mode: "chat", state: "running", ctxPct: 0, detail: "full" };
  op("session.snapshot", { session, turns: [], tasks: [], asks: [], artifacts: [] });
  op("turn.open", { turn: { id: "t1", user: "run the fit for all stations" } });
  op("block.add", { block: { id: "t1:b1", turnId: "t1", kind: "text", state: "ok", startedAt: T0, summary: "", body: "It needs one decision." } });
  op("ask.open", { ask });
  return list;
}

/** Serve the session with `ask` open (and each session of `others`, by
 * its id, with its own Ask; with `others` the list of conversations names
 * them all); the bodies of the POSTs the page makes are pushed to the
 * returned list. */
async function serve(
  page: Page,
  ask: Record<string, unknown>,
  others: Record<string, Record<string, unknown>> = {},
): Promise<{ url: string; body: unknown }[]> {
  const asks: Record<string, Record<string, unknown>> = { [SID]: ask, ...others };
  const rows = Object.keys(others).length === 0 ? [] : Object.keys(asks).map((sid, index) => ({
    session_id: sid,
    name: `Conversation ${sid}`,
    state: "running",
    venue: "local",
    updated_at: Math.floor(T0 / 1000) - index,
  }));
  const posts: { url: string; body: unknown }[] = [];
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
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "POST") {
      posts.push({ url: url.pathname, body: request.postDataJSON() });
      return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
    }
    const sid = /\/sessions\/([^/]+)\/events$/.exec(url.pathname)?.[1];
    const own = sid === undefined ? undefined : asks[sid];
    if (sid !== undefined && own !== undefined) {
      const body = `retry: 3600000\n\n${ops(own, sid).map((op) => `data: ${JSON.stringify(op)}\n\n`).join("")}`;
      return route.fulfill({ status: 200, contentType: "text/event-stream", body });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ snapshots: rows, count: rows.length }) });
  });
  return posts;
}

/** What makes an option look marked. */
function look(option: Locator): Promise<{ background: string; shadow: string; weight: string; pointer: string }> {
  return option.evaluate((el) => {
    const style = getComputedStyle(el);
    return { background: style.backgroundColor, shadow: style.boxShadow, weight: style.fontWeight, pointer: getComputedStyle(el, "::before").visibility };
  });
}

/** Open the session and wait until its card is past the first moment in
 * which a key is not an answer. */
async function open(page: Page, name: string): Promise<Locator> {
  await page.goto(`/app/next/s/${SID}`);
  const card = page.getByRole("group", { name });
  await expect(card).toBeVisible();
  await page.waitForTimeout(900);
  return card;
}

for (const [width, height] of [[375, 812], [1440, 900]] as const) {
  test(`an approval takes the focus, marks its choice visibly and names its keys at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const posts = await serve(page, APPROVAL);
    const card = await open(page, "Approval needed: Run shell command: python src/fit.py --station all");

    // rubric-08: the card has the focus and says how to answer it.
    await expect(card).toBeFocused();
    await expect(card.locator(".r4-ask-keys")).toHaveText("1–3 answer · ↑ ↓ then Enter · Esc to refuse");
    await expect(card.locator(".r4-ask-keys")).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    // rubric-09: the marked option is drawn differently, not by colour alone.
    const once = card.getByRole("button", { name: "1 Yes, once" });
    const always = card.getByRole("button", { name: "2 Yes, always for shell_exec this session" });
    // Task D-25: no option is marked until the user marks one, and Enter
    // on the fresh card answers nothing and says so.
    await expect(card.locator('.r4-ask-option[aria-pressed="true"]')).toHaveCount(0);
    await page.keyboard.press("Enter");
    await expect(card.getByRole("status")).toHaveText("No answer is marked yet. Press a number, or ↑ ↓ and then Enter.");
    expect(posts).toEqual([]);
    await page.keyboard.press("ArrowDown");
    await expect(once).toHaveAttribute("aria-pressed", "true");
    const marked = await look(once);
    const plain = await look(always);
    expect(marked.background).not.toBe(plain.background);
    expect(marked.shadow).not.toBe(plain.shadow);
    expect(marked.pointer).toBe("visible");
    expect(plain.pointer).toBe("hidden");
    await page.keyboard.press("ArrowDown");
    await expect(always).toHaveAttribute("aria-pressed", "true");
    expect(await look(always)).toEqual(marked);
    expect(await look(once)).toEqual(plain);
    await page.keyboard.press("ArrowUp");

    // A letter is no answer; it says which keys are.
    await page.keyboard.press("a");
    await expect(card.getByRole("status")).toHaveText("That key is not an answer. 1–3 answer · ↑ ↓ then Enter · Esc to refuse");
    expect(posts).toEqual([]);

    // A standing grant is not taken by its digit: it is marked, then confirmed.
    await page.keyboard.press("2");
    await expect(card.getByRole("button", { name: "Confirm: Yes, always for shell_exec this session" })).toBeVisible();
    expect(posts).toEqual([]);

    // rubric-10: Confirm goes away when the arrows take the mark off the
    // standing grant; the focus stays on the card, whose keys go on working.
    await always.click();
    const confirm = card.getByRole("button", { name: "Confirm: Yes, always for shell_exec this session" });
    await expect(confirm).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(confirm).toHaveCount(0);
    await expect(once).toHaveAttribute("aria-pressed", "true");
    await expect(card).toBeFocused();
    await page.keyboard.press("b");
    await expect(card.getByRole("status")).toHaveText("That key is not an answer. 1–3 answer · ↑ ↓ then Enter · Esc to refuse");
    expect(posts).toEqual([]);

    // rubric-10: Escape asks with two controls; from an option button the focus stays on the card.
    await once.focus();
    await page.keyboard.press("Escape");
    await expect(card.getByRole("button", { name: "Refuse", exact: true })).toBeVisible();
    await expect(card.getByRole("button", { name: "Go back" })).toBeVisible();
    await expect(card.locator(".r4-ask-keys")).toHaveText("Enter refuses · Esc goes back");
    await expect(card).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(once).toBeVisible();
    expect(posts).toEqual([]);

    // A finger-sized target on a narrow screen.
    const box = await once.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(width < 768 ? 44 : 36);

    await page.keyboard.press("1");
    await expect.poll(() => posts).toEqual([{ url: `/gw/companion/sessions/${SID}/approvals/1/decision`, body: { decision: "once" } }]);
  });
}

/** The note field's label, as the card shows it now. */
function noteLabel(card: Locator): Locator {
  return card.locator(".r4-ask-note label");
}

for (const choice of [
  { arrows: ["ArrowDown", "ArrowUp"], name: "1 1-D ak135", label: "1-D ak135", other: "2 3-D local", away: "ArrowDown", back: "ArrowUp" },
  { arrows: ["ArrowDown", "ArrowDown"], name: "2 3-D local", label: "3-D local", other: "1 1-D ak135", away: "ArrowUp", back: "ArrowDown" },
]) {
  test(`by keys alone a note goes with the option the arrows chose: ${choice.name} (web-next-persona-05, -rubric-11)`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const posts = await serve(page, QUESTION);
    const card = await open(page, "Question: Which velocity model?");
    await expect(card).toBeFocused();
    for (const arrow of choice.arrows) await page.keyboard.press(arrow);
    const chosen = card.getByRole("button", { name: choice.name });
    await expect(chosen).toHaveAttribute("aria-pressed", "true");

    // Tab enters the options at the marked one and goes on to the actions:
    // it never moves the mark and never changes the card's stage.
    await page.keyboard.press("Tab");
    await expect(chosen).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(card.getByRole("button", { name: "Add a note" })).toBeFocused();
    await expect(chosen).toHaveAttribute("aria-pressed", "true");
    await expect(card.getByRole("textbox")).toHaveCount(0);

    await page.keyboard.press("Enter");
    const note = card.getByRole("textbox", { name: `Note sent with: ${choice.name}` });
    await expect(note).toBeFocused();
    await expect(chosen).toBeVisible();
    await expect(card.getByRole("button", { name: `Send “${choice.label}” with this note` })).toBeVisible();
    await expect(card.getByRole("button", { name: "Back to the choices" })).toBeVisible();
    await expect(card.locator(".r4-ask-keys")).toHaveText("Enter sends · ↑ ↓ on a choice changes the answer · Esc back to the choices");
    await page.keyboard.type("use the newer grid");
    await expect(note).toHaveValue("use the newer grid");

    // Back to the options and on to the field again by Tab: the answer stays.
    await page.keyboard.press("Shift+Tab");
    await expect(chosen).toBeFocused();
    await expect(noteLabel(card)).toHaveText(`Note sent with: ${choice.name}`);
    // The arrows change the answer the note goes with, and say so.
    await page.keyboard.press(choice.away);
    await expect(noteLabel(card)).toHaveText(`Note sent with: ${choice.other}`);
    await expect(card.getByRole("button", { name: choice.other })).toBeFocused();
    await page.keyboard.press(choice.back);
    await expect(noteLabel(card)).toHaveText(`Note sent with: ${choice.name}`);
    await page.keyboard.press("Tab");
    await expect(note).toBeFocused();
    await expect(noteLabel(card)).toHaveText(`Note sent with: ${choice.name}`);
    await expect(note).toHaveValue("use the newer grid");
    expect(posts).toEqual([]);

    // The keys line says "Enter sends", and names the choices as the place
    // to change the answer: Enter sends from there too.
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press(choice.away);
    await page.keyboard.press(choice.back);
    await expect(chosen).toBeFocused();
    await page.keyboard.press("Enter");
    await expect.poll(() => posts).toEqual([
      { url: `/gw/companion/sessions/${SID}/questions/1/answer`, body: { answer: `${choice.label}\nuse the newer grid` } },
    ]);
  });
}

test("Tab through an approval never marks the standing grant (web-next-persona-05, D1)", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const posts = await serve(page, APPROVAL);
  const card = await open(page, "Approval needed: Run shell command: python src/fit.py --station all");
  const once = card.getByRole("button", { name: "1 Yes, once" });
  // Nothing is marked yet (task D-25): Tab enters at the narrowest answer, which is thereby marked.
  await expect(card.locator('.r4-ask-option[aria-pressed="true"]')).toHaveCount(0);
  await page.keyboard.press("Tab");
  await expect(once).toBeFocused();
  await page.keyboard.press("Tab");
  // The next stop is outside the options: no Confirm button came and went.
  await expect(card.locator(".r4-ask-option:focus")).toHaveCount(0);
  await expect(once).toHaveAttribute("aria-pressed", "true");
  await expect(card.getByRole("button", { name: /^Confirm:/ })).toHaveCount(0);
  expect(posts).toEqual([]);
});

test("a conversation opened by Enter on its sidebar row gives its card the focus (web-next-rubric-08)", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const posts = await serve(page, APPROVAL, { s2: QUESTION });
  const approval = await open(page, "Approval needed: Run shell command: python src/fit.py --station all");
  await expect(approval).toBeFocused();
  const question = page.getByRole("group", { name: "Question: Which velocity model?" });
  for (const [sid, card] of [["s2", question], [SID, approval], ["s2", question]] as const) {
    const row = page.locator(`button.r4-session[data-sid="${sid}"]`);
    await row.focus();
    await page.keyboard.press("Enter");
    await expect(card).toBeVisible();
    await expect(card).toBeFocused();
  }
  // The Enter that opened the conversation answered nothing.
  expect(posts).toEqual([]);
});

test("a card that opens while a message is being typed leaves the keys in the message", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const posts = await serve(page, APPROVAL);
  // The first stream ends before the Ask; the browser asks again after
  // `retry`, and that second stream brings it: by then the user is typing.
  const all = ops(APPROVAL);
  let streams = 0;
  await page.route(`**/sessions/${SID}/events*`, (route) => {
    streams += 1;
    const part = streams === 1 ? all.slice(0, -1) : all.slice(-1);
    const body = `retry: 1500\n\n${part.map((op) => `id: ${op.seq}\ndata: ${JSON.stringify(op)}\n\n`).join("")}`;
    return route.fulfill({ status: 200, contentType: "text/event-stream", body });
  });
  await page.goto(`/app/next/s/${SID}`);
  const composer = page.locator("textarea.r4-composer-input");
  await expect(composer).toBeEnabled();
  await composer.click();
  await page.keyboard.type("plot 2");
  const card = page.getByRole("group", { name: "Approval needed: Run shell command: python src/fit.py --station all" });
  await expect(card).toBeVisible();
  await page.keyboard.type("13 stations");
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue("plot 213 stations");
  await expect(page.locator(".r4-app-ask-status")).toContainText("Approval needed: Run shell command");
  // The card's keys do not work from the message box: a line says how to answer.
  const away = page.locator(".r4-app-ask-away");
  await expect(away).toHaveText(/^This card waits for your answer\. Click it, or press Shift\+Tab until it has the focus/);
  await expect(away).toBeInViewport();
  for (let presses = 0; presses < 12 && (await card.locator(":focus").count()) === 0; presses += 1) await page.keyboard.press("Shift+Tab");
  await expect(card.locator(":focus")).toHaveCount(1);
  await expect(away).toHaveCount(0);
  await expect(composer).toHaveValue("plot 213 stations");
  expect(posts).toEqual([]);
});

test("after the card is answered by a key, what is typed next goes into the message (web-next-rubric-08, D3)", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const posts = await serve(page, APPROVAL);
  // The stream ends after the Ask; once the answer is posted, the next
  // stream the browser opens closes the Ask.
  const all = ops(APPROVAL);
  const resolve = { v: 1, sid: SID, seq: all.length + 1, at: T0 + all.length, op: "ask.resolve", askId: "approval:1", answer: "once" };
  let streams = 0;
  let resolved = false;
  await page.route(`**/sessions/${SID}/events*`, (route) => {
    streams += 1;
    let part: Record<string, unknown>[] = streams === 1 ? all : [];
    if (streams > 1 && posts.length > 0 && !resolved) {
      resolved = true;
      part = [resolve];
    }
    const body = `retry: 500\n\n${part.map((op) => `id: ${op.seq}\ndata: ${JSON.stringify(op)}\n\n`).join("")}`;
    return route.fulfill({ status: 200, contentType: "text/event-stream", body });
  });
  const card = await open(page, "Approval needed: Run shell command: python src/fit.py --station all");
  await expect(card).toBeFocused();
  await page.keyboard.press("1");
  await expect.poll(() => posts.length).toBe(1);
  await expect(card).toHaveCount(0);
  // The focus is not left on the page: it is in the message box.
  const composer = page.locator("textarea.r4-composer-input");
  await expect(composer).toBeFocused();
  await page.keyboard.type("next message");
  await expect(composer).toHaveValue("next message");
});
