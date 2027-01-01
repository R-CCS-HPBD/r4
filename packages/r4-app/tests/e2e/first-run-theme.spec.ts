/**
 * The first screen, the account bar, the narrow layout, the colour scheme
 * and the button roles in a real browser (UX review 2026-12-30:
 * web-next-rubric-24, web-next-persona-15, web-next-persona-27,
 * web-next-rubric-35, web-next-rubric-38). Hermetic: every `/auth` and
 * `/gw` request is answered here; nothing reaches a backend.
 */

import { mkdirSync } from "node:fs";
import { join } from "node:path";

import AxeBuilder from "@axe-core/playwright";
import { type Locator, type Page, expect, test } from "@playwright/test";

import { BUILT_APP_URL } from "../../playwright.config";

test.use({ baseURL: BUILT_APP_URL });

const T0 = Date.UTC(2026, 11, 30, 9, 0, 0);
const SID = "s-run";
const WORKFLOW = "steplane_two_step_fixture";

/** Screenshots for a person to look at, only when a directory is named. */
const SHOTS = process.env.R4_APP_E2E_SHOTS;

async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined || SHOTS === "") return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });
}

/** A conversation with one finished answer and one that is running. */
function ops(): Record<string, unknown>[] {
  const list: Record<string, unknown>[] = [];
  const op = (name: string, fields: Record<string, unknown>) =>
    list.push({ v: 1, sid: SID, seq: list.length + 1, at: T0 + list.length, op: name, ...fields });
  const session = { id: SID, project: "default", title: "Station fit", venue: "local", model: "test-model", mode: "chat", state: "working", ctxPct: 0, detail: "full" };
  op("session.snapshot", { session, turns: [], tasks: [], asks: [], artifacts: [] });
  op("turn.open", { turn: { id: "t1", user: "what is new?" } });
  op("block.add", { block: { id: "b1", turnId: "t1", kind: "text", state: "ok", startedAt: T0 + 2, summary: "Three stations were added." } });
  op("turn.close", { turnId: "t1", status: "done" });
  op("turn.open", { turn: { id: "t2", user: "fit them all" } });
  return list;
}

interface Served {
  posts: string[];
  /** Answer `/auth/session` with 401. */
  signedOut: boolean;
}

interface Scenario {
  /** No conversation in the list. */
  empty?: boolean;
  signedOut?: boolean;
}

interface Reply {
  status: number;
  contentType: string;
  body: string;
}

function json(body: unknown, status = 200): Reply {
  return { status, contentType: "application/json", body: JSON.stringify(body) };
}

function stream(list: Record<string, unknown>[]): Reply {
  return { status: 200, contentType: "text/event-stream", body: `retry: 3600000\n\n${list.map((op) => `data: ${JSON.stringify(op)}\n\n`).join("")}` };
}

/** The events of a conversation: the running one, or a new empty one. */
function events(sid: string): Reply {
  if (sid === SID) return stream(ops());
  const session = { id: sid, project: "default", title: "", venue: "local", model: "test-model", mode: "chat", state: "idle", ctxPct: 0, detail: "full" };
  return stream([{ v: 1, sid, seq: 1, at: T0, op: "session.snapshot", session, turns: [], tasks: [], asks: [], artifacts: [] }]);
}

/** The lists of the service pages, by the end of the path. */
const LISTS: readonly (readonly [string, unknown])[] = [
  ["/gw/workflows", { status: "ok", count: 1, workflows: [{ name: WORKFLOW, version: "1.0.0", versions: ["1.0.0"], description: "Synthetic fixture" }] }],
  ["/gw/models", { models: [{ name: "chat-large" }], total: 1 }],
  ["/gw/llm/v1/models", { data: [{ id: "chat-small" }] }],
  ["/gw/ops/connect-info", { default_models: { chat: "chat-small" }, role_models: {} }],
];

function read(path: string, scenario: Scenario): Reply {
  const sid = /\/sessions\/([^/]+)\/events$/.exec(path)?.[1];
  if (sid !== undefined) return events(sid);
  const list = LISTS.find(([end]) => path.endsWith(end));
  if (list !== undefined) return json(list[1]);
  const snapshots = scenario.empty === true ? [] : [{ session_id: SID, name: "Station fit", state: "ongoing", venue: "local", updated_at: Math.floor(T0 / 1000), archived_at: "" }];
  return json({ snapshots, count: snapshots.length });
}

async function serve(page: Page, scenario: Scenario = {}): Promise<Served> {
  const served: Served = { posts: [], signedOut: scenario.signedOut === true };
  const session = {
    user_id: "scientist",
    email: "scientist.with.a.long.name@example.invalid",
    is_admin: false,
    project_id: "default",
    project_memberships: ["default", "seismo-lab"],
    membership_mode: "enforce",
    expires_at: Math.floor(Date.now() / 1000) + 8 * 3600 - 60,
  };
  await page.route("**/auth/**", (route) => route.fulfill(served.signedOut ? json({ detail: "No session" }, 401) : json(session)));
  await page.route("**/gw/**", (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() !== "POST") return route.fulfill(read(path, scenario));
    served.posts.push(path);
    return route.fulfill(path.endsWith("/companion/sessions") ? json({ session_id: "s-new", name: "" }, 201) : json({}));
  });
  return served;
}

/** The box of `control` on the page. */
async function boxOf(control: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const box = await control.boundingBox();
  if (box === null) throw new Error("the control is not on the page");
  return box;
}

function pageOverflows(page: Page): Promise<boolean> {
  return page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
}

async function contrastViolations(page: Page): Promise<string[]> {
  const result = await new AxeBuilder({ page }).withRules(["color-contrast"]).analyze();
  return result.violations.flatMap((violation) => violation.nodes.map((node) => `${node.target.join(" ")}: ${node.failureSummary ?? ""}`));
}

interface Look {
  background: string;
  border: string;
  radius: string;
  color: string;
  font: string;
}

function lookOf(control: Locator): Promise<Look> {
  return control.evaluate((el) => {
    const style = getComputedStyle(el);
    return {
      background: style.backgroundColor,
      border: `${style.borderTopWidth} ${style.borderTopStyle} ${style.borderTopColor}`,
      radius: style.borderTopLeftRadius,
      color: style.color,
      font: `${style.fontSize} ${style.fontFamily}`,
    };
  });
}

test.describe("the first screen (web-next-rubric-24, web-next-persona-15)", () => {
  for (const [width, height] of [[1440, 900], [375, 812]] as const) {
    test(`an empty account at ${width}px: what R4 is for, examples, one New conversation button in view`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      const served = await serve(page, { empty: true });
      await page.goto("/app/next/");
      const home = page.locator(".r4-app-home");
      await expect(home.getByRole("heading", { name: "What do you want to work on?" })).toBeVisible();
      await expect(home).toContainText("R4 is an assistant for research work.");
      await expect(home).not.toContainText("on the left");
      const visible = await page.getByRole("button", { name: "New conversation" }).evaluateAll(
        (buttons) => buttons.filter((button) => (button as HTMLElement).offsetParent !== null).length,
      );
      expect(visible).toBe(1);
      expect(await pageOverflows(page)).toBe(false);
      await shot(page, `first-run-${width}`);

      // An example: a conversation with the words in the message box, nothing sent.
      const example = home.getByRole("button", { name: "Help me write a job script that runs my Python program on one GPU node." });
      await expect(example).toBeVisible();
      await example.click();
      const box = page.getByRole("textbox", { name: "Message" });
      await expect(box).toHaveValue("Help me write a job script that runs my Python program on one GPU node.");
      // The whole of it is seen: the box is as high as its text.
      const cut = await box.evaluate((el) => el.scrollHeight - el.clientHeight);
      expect(cut).toBeLessThanOrEqual(1);
      expect(served.posts.some((path) => path.endsWith("/queue"))).toBe(false);
      await shot(page, `first-run-example-${width}`);
    });
  }

  test("375: an example that could not be started is kept above the heading, and the example pressed next replaces it", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await serve(page, { empty: true });
    const create = "**/gw/companion/sessions";
    await page.route(create, (route) =>
      route.request().method() === "POST" ? route.fulfill(json({ detail: "upstream unavailable" }, 503)) : route.fallback(),
    );
    await page.goto("/app/next/");
    const home = page.locator(".r4-app-home");
    await home.getByRole("button", { name: "Help me write a job script that runs my Python program on one GPU node." }).click();
    await expect(home.getByRole("alert")).toContainText("could not be started");
    const kept = page.locator(".r4-app-kept");
    await expect(kept.getByRole("status")).toHaveText(/^Your request is kept\./);
    await expect(kept.locator(".r4-app-kept-text")).toHaveText("Help me write a job script that runs my Python program on one GPU node.");
    // It lies over nothing of the page: the heading begins under it.
    const keptBox = await boxOf(kept);
    const heading = await boxOf(home.getByRole("heading", { name: "What do you want to work on?" }));
    expect(heading.y).toBeGreaterThanOrEqual(keptBox.y + keptBox.height);
    expect(await pageOverflows(page)).toBe(false);
    await shot(page, "first-run-example-kept-375");

    await page.unroute(create);
    await home.getByRole("button", { name: "Show me how to read a CSV file and plot two of its columns." }).click();
    await expect(page.getByRole("textbox", { name: "Message" })).toHaveValue("Show me how to read a CSV file and plot two of its columns.");
  });

  test("signed out: the gate says what the service is and which account to use, with the app's Sign in button", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await serve(page, { signedOut: true });
    await page.goto("/app/next/");
    const gate = page.locator(".r4-app-gate");
    await expect(gate).toContainText("R4 is an assistant for research work");
    await expect(gate).toContainText("Sign in with your institute account.");
    const signIn = gate.getByRole("button", { name: "Sign in" });
    const look = await lookOf(signIn);
    // Not the browser's own button: the filled primary role.
    expect(look.border).toMatch(/^1px solid/);
    expect(look.background).not.toBe("rgb(239, 239, 239)");
    expect(await pageOverflows(page)).toBe(false);
    await shot(page, "gate-375");
  });
});

test.describe("the account bar (web-next-persona-15, web-next-persona-27)", () => {
  test("wide: the project has a visible label, the time left says what ends, the access phrase is plain", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await serve(page);
    await page.goto("/app/next/");
    const bar = page.getByRole("banner");
    await expect(bar.locator("label.r4-app-project-label")).toHaveText("Project");
    await expect(bar.getByRole("combobox", { name: "Project" })).toHaveValue("default");
    await expect(bar.locator(".r4-app-expiry")).toHaveText("Signed in · 7 h left");
    await expect(bar.locator(".r4-app-membership")).toHaveText("Access is checked for each project");
    await expect(bar.getByRole("button", { name: "Sign out" })).toBeVisible();
    await shot(page, "bar-1440");
  });

  for (const width of [900, 1024]) {
    test(`${width}: the wide bar is one row, with Sign out in it`, async ({ page }) => {
      await page.setViewportSize({ width, height: 700 });
      await serve(page);
      await page.goto(`/app/next/s/${SID}`);
      const bar = page.getByRole("banner");
      await expect(bar.locator(".r4-app-expiry")).toHaveText("Signed in · 7 h left");
      expect((await boxOf(bar)).height).toBeLessThanOrEqual(60);
      const parts = await bar.evaluate((header) =>
        Array.from(header.children)
          .filter((el) => (el as HTMLElement).offsetParent !== null && !el.classList.contains("r4-app-skip"))
          .map((el) => {
            const rect = el.getBoundingClientRect();
            return { middle: Math.round(rect.top + rect.height / 2), left: rect.left, right: rect.right };
          }),
      );
      const middles = parts.map((part) => part.middle);
      expect(Math.max(...middles) - Math.min(...middles)).toBeLessThanOrEqual(2);
      expect(parts.every((part) => part.left >= 0 && part.right <= width)).toBe(true);
      // The project can still be chosen and the user is still named.
      await expect(bar.getByRole("combobox", { name: "Project" })).toBeVisible();
      await expect(bar.locator(".r4-app-user")).toBeVisible();
      await expect(bar.getByRole("button", { name: "Sign out" })).toBeVisible();
      expect(await pageOverflows(page)).toBe(false);
      await shot(page, `bar-${width}`);
    });
  }

  test("375: the bar is one row, nothing of it is cut, and the account's facts are one press away", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await serve(page);
    await page.goto(`/app/next/s/${SID}`);
    const bar = page.getByRole("banner");
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
    expect((await boxOf(bar)).height).toBeLessThanOrEqual(60);
    // Every part of the bar is on one line and inside the screen.
    const parts = await bar.evaluate((header) =>
      Array.from(header.children)
        .filter((el) => (el as HTMLElement).offsetParent !== null && !el.classList.contains("r4-app-skip"))
        .map((el) => {
          const rect = el.getBoundingClientRect();
          return { name: el.className, middle: Math.round(rect.top + rect.height / 2), left: rect.left, right: rect.right };
        }),
    );
    expect(parts.map((part) => part.name)).toEqual(["r4-app-menu", "r4-app-brand", "r4-app-project-label", "r4-app-project", "r4-app-account"]);
    const middles = parts.map((part) => part.middle);
    expect(Math.max(...middles) - Math.min(...middles)).toBeLessThanOrEqual(2);
    expect(parts.every((part) => part.left >= 0 && part.right <= 375)).toBe(true);
    expect(await pageOverflows(page)).toBe(false);
    // The drawer's button has a word.
    await expect(bar.getByRole("button", { name: "Menu", exact: true })).toHaveText("☰ Menu");
    await shot(page, "bar-375");

    // The account: the name is cut with an ellipsis, the whole of it and Sign out are in its menu.
    const account = bar.locator("details.r4-app-account");
    await account.locator("summary").click();
    const menu = account.locator(".r4-app-account-menu");
    await expect(menu).toContainText("scientist.with.a.long.name@example.invalid");
    await expect(menu).toContainText("Signed in · 7 h left");
    await expect(menu).toContainText("Access is checked for each project");
    const signOut = menu.getByRole("button", { name: "Sign out" });
    await expect(signOut).toBeVisible();
    const menuBox = await boxOf(menu);
    expect(menuBox.x).toBeGreaterThanOrEqual(0);
    expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(375);
    await shot(page, "bar-375-account");
    // A press on the name in the menu leaves it open: the name can be selected.
    await menu.locator(".r4-app-user").click();
    await expect(menu).toBeVisible();
    await expect(signOut).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();

    // Stop is a finger's size (web-next-persona-27).
    const stop = await boxOf(page.getByRole("button", { name: "Stop", exact: true }));
    expect(stop.height).toBeGreaterThanOrEqual(40);
    expect(stop.width).toBeGreaterThanOrEqual(40);

    // The open drawer takes the whole width: no strip of the page beside it.
    await bar.getByRole("button", { name: "Menu", exact: true }).click();
    const drawer = page.getByRole("complementary", { name: "Workspace" });
    await expect(drawer).toBeVisible();
    const drawerBox = await boxOf(drawer);
    expect(drawerBox.x).toBe(0);
    expect(drawerBox.width).toBe(375);
    const barNow = await boxOf(bar);
    expect(Math.round(drawerBox.y)).toBe(Math.round(barNow.y + barNow.height));
    await shot(page, "drawer-375");
  });

  test("320: the account's menu keeps its place in the row and opens", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    await serve(page);
    await page.goto(`/app/next/s/${SID}`);
    const bar = page.getByRole("banner");
    const name = bar.locator("details.r4-app-account summary");
    const box = await boxOf(name);
    expect(box.width).toBeGreaterThanOrEqual(40);
    expect(box.x + box.width).toBeLessThanOrEqual(320);
    expect((await boxOf(bar)).height).toBeLessThanOrEqual(60);
    await expect(bar.getByRole("combobox", { name: "Project" })).toBeVisible();
    await name.click();
    await expect(bar.getByRole("button", { name: "Sign out" })).toBeVisible();
    expect(await pageOverflows(page)).toBe(false);
    await shot(page, "bar-320-account");
  });

  test("768: the drawer is a column and the page behind it is dimmed", async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 1024 });
    await serve(page);
    await page.goto(`/app/next/s/${SID}`);
    const bar = page.getByRole("banner");
    await bar.getByRole("button", { name: "Menu", exact: true }).click();
    const drawer = page.getByRole("complementary", { name: "Workspace" });
    await expect(drawer).toBeVisible();
    const box = await boxOf(drawer);
    expect(box.x).toBe(0);
    expect(box.width).toBe(352);
    expect(await drawer.evaluate((el) => getComputedStyle(el).boxShadow)).not.toBe("none");
    expect(await pageOverflows(page)).toBe(false);
    // The bar stays in reach above it: Menu closes the drawer again.
    await bar.getByRole("button", { name: "Menu", exact: true }).click();
    await expect(drawer).toBeHidden();
    await shot(page, "drawer-768-closed");
  });
});

test.describe("the colour scheme follows the system (web-next-rubric-35)", () => {
  const PAGES: readonly (readonly [string, string, Scenario])[] = [
    ["conversation", `/app/next/s/${SID}`, {}],
    ["home", "/app/next/", { empty: true }],
    ["gate", "/app/next/", { signedOut: true }],
    ["models", "/app/next/models", {}],
    ["workflows", "/app/next/workflows", {}],
  ];

  for (const [name, path, scenario] of PAGES) {
    test(`${name}: light and dark differ, each is one scheme, and light text can be read`, async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await serve(page, scenario);
      const surfaces = async () =>
        page.evaluate(() => {
          const luminance = (colour: string): number => {
            const [r, g, b] = (colour.match(/[\d.]+/g) ?? []).map(Number) as [number, number, number];
            return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
          };
          const filled = Array.from(document.querySelectorAll<HTMLElement>("body, body *"))
            .filter((el) => el.offsetParent !== null || el === document.body)
            .map((el) => ({ el, style: getComputedStyle(el) }))
            // Big boxes with a fill of their own: the surfaces of the page.
            .filter(({ el, style }) => !/rgba\(.*, 0\)|transparent/.test(style.backgroundColor) && el.getBoundingClientRect().width > 200 && el.getBoundingClientRect().height > 60)
            .map(({ style }) => luminance(style.backgroundColor));
          return { body: getComputedStyle(document.body).backgroundColor, min: Math.min(...filled), max: Math.max(...filled) };
        });

      await page.emulateMedia({ colorScheme: "dark" });
      await page.goto(path);
      await expect(page.locator(".r4-app-bar, .r4-app-gate").first()).toBeVisible();
      await page.waitForTimeout(300);
      const dark = await surfaces();
      await shot(page, `scheme-dark-${name}`);
      // Dark: no light surface anywhere on the page.
      expect(dark.max).toBeLessThan(0.3);

      await page.emulateMedia({ colorScheme: "light" });
      await page.waitForTimeout(100);
      const light = await surfaces();
      await shot(page, `scheme-light-${name}`);
      expect(light.body).not.toBe(dark.body);
      // Light: no dark surface anywhere on the page.
      expect(light.min).toBeGreaterThan(0.7);
      expect(await contrastViolations(page)).toEqual([]);
    });
  }
});

test.describe("one look per button role (web-next-rubric-38)", () => {
  test("default, primary and danger buttons look the same in the shell, Workflows and Model Services", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: "dark" });
    await serve(page);
    await page.goto(`/app/next/s/${SID}`);
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
    await shot(page, "roles-conversation");

    const signOut = await lookOf(page.getByRole("button", { name: "Sign out" }));
    // Not the browser's own grey button with an outset border.
    expect(signOut.border).toMatch(/^1px solid/);
    expect(signOut.background).not.toBe("rgb(239, 239, 239)");
    const newConversation = await lookOf(page.locator(".r4-app-sidebar .r4-app-new"));
    const stop = await lookOf(page.getByRole("button", { name: "Stop", exact: true }));
    const filter = await lookOf(page.getByRole("searchbox", { name: "Filter conversations" }));
    expect(filter.border).toBe(signOut.border);
    expect(filter.background).not.toBe("rgb(255, 255, 255)");
    expect(newConversation.background).not.toBe(signOut.background);
    expect(stop.color).not.toBe(signOut.color);

    // The message box's Send is the primary role once there is something to send.
    await page.getByRole("textbox", { name: "Message" }).fill("and plot them");
    const send = await lookOf(page.locator(".r4-composer-send"));
    expect(send.background).toBe(newConversation.background);
    expect(send.color).toBe(newConversation.color);

    await page.goto("/app/next/models");
    const refresh = page.locator(".r4-ms-refresh");
    await expect(refresh).toBeVisible();
    const refreshLook = await lookOf(refresh);
    expect({ ...refreshLook, font: "" }).toEqual({ ...signOut, font: "" });
    await shot(page, "roles-models");

    await page.goto("/app/next/workflows");
    const plain = page.locator(".r4-workflow-workbench button:not(.r4-workflow-primary):not(.r4-workflow-danger)").first();
    await expect(plain).toBeVisible();
    expect({ ...(await lookOf(plain)), font: "" }).toEqual({ ...signOut, font: "" });
    const primary = page.locator(".r4-workflow-workbench button.r4-workflow-primary").first();
    if ((await primary.count()) > 0) {
      const look = await lookOf(primary);
      expect(look.background).toBe(newConversation.background);
      expect(look.border).toBe(newConversation.border);
    }
    await shot(page, "roles-workflows");
  });
});
