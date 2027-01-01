/** The console and the edge's login session: the cookie is HttpOnly, as the
 * sidecar sets it, so only the browser can send it. */

import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { logIn, SESSION_USER, startEdge, type Edge } from "./edge";

const JOBS = { jobs: [{ job_id: "job-fixture0001", job_type: "workflow", status: "running" }] };
const WORKFLOW = "steplane_two_step_fixture";
/** The run form's answers, shapes as in run.pw.ts. */
const RUN_FORM = {
  "/gw/workflows": { status: "ok", count: 0, workflows: [] },
  "/gw/workflows/executions": { status: "ok", count: 0, executions: [], next_cursor: null },
  [`/gw/workflows/${WORKFLOW}/plan`]: {
    status: "ok",
    plan_id: "plan-0123",
    digest: "sha256:0123",
    expires_at: "2026-12-31T02:20:43+00:00",
    signed: { workflow_name: WORKFLOW, version: "1.0.0" },
    workflow_name: WORKFLOW,
    version: "1.0.0",
    steps: [{ name: "produce", lane: "podman-staged", gate: false }],
    lane: "podman-staged",
    max_wall_seconds: 7200,
    max_gpu_hours: 0,
  },
};

let edge: Edge;

test.beforeEach(async () => { edge = await startEdge({ json: { "/gw/jobs": JOBS, ...RUN_FORM }, sessionRequired: true }); });
test.afterEach(() => edge.close());

const signIn = (page: Page) => page.getByRole("link", { name: "Sign in" });
const footer = (page: Page) => page.locator(".r4-sidebar-footer");
const SIGNED_IN_TAB = `/auth/web-login?redirect_to=${encodeURIComponent("/app/signed-in")}`;

/** The line above a kept page once the person is signed in again. */
const back = (page: Page) => page.getByRole("status").filter({ hasText: "You are signed in again" });
const NOTICE = "Cannot reach the server, so your sign-in state is unknown.";
const badGateway = { status: 502, body: "Bad Gateway" };

/**
 * The edge ends the session while the page is open and at rest. A request the
 * page was still starting would be refused first, and the console would hold
 * the page links before the test's own step (2026-12-30: main went red on
 * loaded runners, the click on a held link waiting to the test's end).
 */
async function endSession(page: Page, context: BrowserContext) {
  await page.waitForLoadState("networkidle");
  await context.clearCookies();
}

/** The person comes back to the tab, as the browser tells the page. */
function comeBack(page: Page) {
  return page.evaluate(() => { window.dispatchEvent(new Event("focus")); });
}

test("a signed-in person sees the name, and Sign out ends the session and takes the page away", async ({ page, context }) => {
  await logIn(context, edge);
  await page.goto(`${edge.url}/app/jobs`);
  await expect(footer(page)).toContainText(SESSION_USER);
  await expect(page.getByText("job-fixture0001")).toBeVisible();
  await expect(signIn(page)).toHaveCount(0);
  expect(await page.evaluate(() => document.cookie)).toBe("");

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "You are signed out" })).toBeFocused();
  await expect(page.getByRole("main")).toContainText("jobs, workflows and sessions of your projects");
  await expect(signIn(page)).toBeVisible();
  // Nothing of the project stays on screen, and nobody is shown as signed in.
  await expect(page.getByText("job-fixture0001")).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(footer(page)).toHaveText("Signed out");
  expect(await context.cookies()).toEqual([]);
});

test("Sign in opens the edge's login page with the way back", async ({ page }) => {
  await page.goto(`${edge.url}/app/`);
  await page.getByRole("link", { name: "Jobs" }).first().click();
  await signIn(page).click();
  await expect(page.getByText("edge login page")).toBeVisible();
  expect(new URL(page.url()).searchParams.get("redirect_to")).toBe("/app/jobs");
});

test("a session that ends while the console is open says so, with Sign in, instead of a 401", async ({ page, context }) => {
  await logIn(context, edge);
  await page.goto(`${edge.url}/app/`);
  await expect(footer(page)).toContainText(SESSION_USER);

  await endSession(page, context);
  await page.getByRole("link", { name: "Jobs" }).first().click();

  const heading = page.getByRole("heading", { name: "Your session has ended" });
  await expect(heading).toBeVisible();
  await expect(heading).toBeFocused();
  await expect(page.getByRole("main")).toContainText("Sign in again");
  await expect(page.getByText("401")).toBeHidden();
  await expect(footer(page)).toHaveText("Signed out");
  await expect(signIn(page)).toHaveAttribute("href", SIGNED_IN_TAB);
  await expect(signIn(page)).toHaveAttribute("target", "_blank");

  // Signed in again and back: the page asks again, and nothing says 401.
  await logIn(context, edge);
  await comeBack(page);
  await expect(page.getByText("job-fixture0001")).toBeVisible();
  await expect(heading).toHaveCount(0);
  await expect(back(page)).toHaveCount(0);
  await expect(page.getByText("401")).toHaveCount(0);
  await expect(footer(page)).toContainText(SESSION_USER);
});

test("an ended session keeps what was typed: sign in in a new tab, come back, go on", async ({ page, context }) => {
  await logIn(context, edge);
  await page.goto(`${edge.url}/app/media`);
  const name = page.getByLabel("Workflow name", { exact: true });
  const input = page.getByLabel("Input parameters (JSON)", { exact: true });
  await name.fill(WORKFLOW);
  await input.fill('{"bucket": "typed-by-hand"}');

  await endSession(page, context);
  await page.getByRole("button", { name: "Plan", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Your session has ended" })).toBeFocused();
  await expect(page.getByRole("main").first()).toContainText("this page and what you typed are kept");
  await expect(name).toBeHidden();

  // Sign in opens beside this page, and comes back to a page that says where to go.
  const [tab] = await Promise.all([context.waitForEvent("page"), signIn(page).click()]);
  await expect(tab.getByText("edge login page")).toBeVisible();
  expect(new URL(tab.url()).searchParams.get("redirect_to")).toBe("/app/signed-in");
  await logIn(context, edge);
  await tab.goto(`${edge.url}/app/signed-in`);
  await expect(tab.getByRole("main")).toContainText("Go back to the tab you were working in");
  await tab.close();

  await page.bringToFront();
  await comeBack(page);
  await expect(page.getByRole("heading", { name: "Your session has ended" })).toHaveCount(0);
  await expect(name).toBeVisible();
  await expect(name).toHaveValue(WORKFLOW);
  await expect(input).toHaveValue('{"bucket": "typed-by-hand"}');
  await expect(footer(page)).toContainText(SESSION_USER);
  // The refused request's line is still on the page: one line says what to do about it.
  await expect(back(page)).toBeFocused();
  await expect(back(page)).toContainText("What you typed is kept");
  await expect(back(page)).toContainText("press its button again");
  await page.getByRole("button", { name: "Plan", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Review plan" })).toBeVisible();
  await expect(back(page)).toHaveCount(0);
});

/** On the run form with a name typed, the session ends on Plan. */
async function endSessionOnTypedPage(page: Page, context: BrowserContext) {
  await logIn(context, edge);
  await page.goto(`${edge.url}/app/media`);
  const name = page.getByLabel("Workflow name", { exact: true });
  await name.fill(WORKFLOW);
  await endSession(page, context);
  await page.getByRole("button", { name: "Plan", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Your session has ended" })).toBeFocused();
  return name;
}

test("the other pages do not replace the page kept under an ended session", async ({ page, context }) => {
  const name = await endSessionOnTypedPage(page, context);
  await expect(page.getByRole("main").first()).toContainText("The other pages open again once you are signed in.");

  const jobs = page.getByRole("link", { name: "Jobs", exact: true });
  await expect(jobs).toHaveAttribute("aria-disabled", "true");
  await jobs.focus();
  await page.keyboard.press("Enter");
  await jobs.click({ force: true });
  expect(new URL(page.url()).pathname).toBe("/app/media");

  await logIn(context, edge);
  await comeBack(page);
  await expect(name).toHaveValue(WORKFLOW);
  await expect(jobs).not.toHaveAttribute("aria-disabled");
  await jobs.click();
  await expect(page.getByText("job-fixture0001")).toBeVisible();
  // Another page: the line about the kept page goes with that page.
  await expect(back(page)).toHaveCount(0);
});

test("an edge that does not answer on the way back leaves the ended session as it is shown", async ({ page, context }) => {
  const name = await endSessionOnTypedPage(page, context);
  const heading = page.getByRole("heading", { name: "Your session has ended" });

  await page.route("**/auth/session", (route) => route.fulfill(badGateway));
  await Promise.all([page.waitForResponse("**/auth/session"), comeBack(page)]);
  await expect(page.getByText(NOTICE)).toHaveCount(0);
  await expect(heading).toBeVisible();
  await expect(name).toBeHidden();
  await expect(footer(page)).toHaveText("Signed out");
  await expect(signIn(page)).toBeVisible();

  await page.unroute("**/auth/session");
  await logIn(context, edge);
  await comeBack(page);
  await expect(name).toHaveValue(WORKFLOW);
});

test("a project that refuses the caller is not a sign-out", async ({ page, context }) => {
  await logIn(context, edge);
  await page.route("**/gw/jobs*", (route) => route.fulfill({ status: 401, json: { error: "Unauthorized" } }));
  await page.goto(`${edge.url}/app/jobs`);
  await expect(page.getByText("The jobs could not be loaded: this project refused the request (401)."))
    .toBeVisible();
  await expect(footer(page)).toContainText(SESSION_USER);
  await expect(signIn(page)).toHaveCount(0);
});

test("an edge that does not answer: the console says so, and Retry asks again and loads the page", async ({ page, context }) => {
  await logIn(context, edge);
  await page.route("**/auth/session", (route) => route.fulfill(badGateway));
  await page.route("**/gw/jobs*", (route) => route.fulfill(badGateway));
  await page.goto(`${edge.url}/app/jobs`);
  const notice = page.getByRole("alert").filter({ hasText: NOTICE });
  await expect(notice).toBeVisible();
  await expect(footer(page)).toContainText("Sign-in state unknown");
  const failed = page.getByText("The jobs could not be loaded: the server is unreachable (502).");
  await expect(failed).toBeVisible();

  // Still down: the button shows it is asking, and the notice says it asked.
  let answer = () => {};
  const held = new Promise<void>((release) => { answer = release; });
  await page.unroute("**/auth/session");
  await page.route("**/auth/session", async (route) => {
    await held;
    await route.fulfill(badGateway);
  });
  await notice.getByRole("button", { name: "Retry" }).click();
  await expect(notice.getByRole("button", { name: "Checking…" })).toBeDisabled();
  answer();
  await expect(notice).toContainText("Asked again: still no answer.");
  await expect(notice.getByRole("button", { name: "Retry" })).toBeEnabled();

  await page.unroute("**/auth/session");
  await page.unroute("**/gw/jobs*");
  await notice.getByRole("button", { name: "Retry" }).click();
  await expect(notice).toHaveCount(0);
  await expect(footer(page)).toContainText(SESSION_USER);
  // The page's own refused request is asked again too.
  await expect(page.getByText("job-fixture0001")).toBeVisible();
  await expect(failed).toHaveCount(0);
});

test("Retry keeps a page the person typed on as it is", async ({ page, context }) => {
  await logIn(context, edge);
  await page.route("**/auth/session", (route) => route.fulfill(badGateway));
  await page.goto(`${edge.url}/app/media`);
  const name = page.getByLabel("Workflow name", { exact: true });
  await name.fill(WORKFLOW);

  await page.unroute("**/auth/session");
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(footer(page)).toContainText(SESSION_USER);
  await expect(name).toHaveValue(WORKFLOW);
});

/** Every request to `path` waits for `release()` and is then answered 502. */
async function holdAnswers(page: Page, path: string) {
  const waiting: (() => void)[] = [];
  let asked = 0;
  await page.unroute(path);
  await page.route(path, async (route) => {
    asked += 1;
    await new Promise<void>((answer) => { waiting.push(answer); });
    await route.fulfill(badGateway);
  });
  return { asked: () => asked, release: () => waiting.splice(0).forEach((answer) => answer()) };
}

test("Retry keeps the keyboard's place while the edge is asked, and asks once at a time", async ({ page, context }) => {
  await logIn(context, edge);
  await page.route("**/auth/session", (route) => route.fulfill(badGateway));
  await page.goto(`${edge.url}/app/jobs`);
  const notice = page.getByRole("alert").filter({ hasText: NOTICE });
  const button = notice.getByRole("button");
  await expect(button).toHaveText("Retry");
  const held = await holdAnswers(page, "**/auth/session");

  await button.focus();
  await page.keyboard.press("Enter");
  await expect(button).toHaveText("Checking…");
  await expect(button).toBeFocused();
  // Busy: a second press does not ask a second time.
  await page.keyboard.press("Enter");
  held.release();
  await expect(notice).toContainText("Asked again: still no answer.");
  await expect(button).toHaveText("Retry");
  await expect(button).toBeFocused();
  expect(held.asked()).toBe(1);

  await page.keyboard.press("Enter");
  await expect(button).toHaveText("Checking…");
  await expect.poll(held.asked).toBe(2);
  held.release();
});

test("Sign out keeps the keyboard's place when the edge does not confirm it", async ({ page, context }) => {
  await logIn(context, edge);
  await page.goto(`${edge.url}/app/jobs`);
  const held = await holdAnswers(page, "**/auth/logout");
  const button = footer(page).getByRole("button");

  await button.focus();
  await page.keyboard.press("Enter");
  await expect(button).toHaveText("Signing out…");
  await expect(button).toBeFocused();
  await page.keyboard.press("Enter");
  held.release();
  await expect(button).toHaveText("Try again");
  await expect(button).toBeFocused();
  expect(held.asked()).toBe(1);

  await page.keyboard.press("Enter");
  await expect.poll(held.asked).toBe(2);
  held.release();
});

test("a sign-out the edge did not confirm says it failed and keeps the person signed in", async ({ page, context }) => {
  await logIn(context, edge);
  await page.goto(`${edge.url}/app/jobs`);
  await page.route("**/auth/logout", (route) => route.fulfill({ status: 502, body: "Bad Gateway" }));
  await page.getByRole("button", { name: "Sign out" }).click();

  await expect(footer(page).getByRole("alert")).toHaveText(
    "Sign-out failed: the server did not confirm it. You may still be signed in.",
  );
  await expect(footer(page)).toContainText(SESSION_USER);
  await expect(page.getByText("job-fixture0001")).toBeVisible();

  // A second failure can be seen: the button is busy while the edge is asked.
  let answer = () => {};
  const held = new Promise<void>((release) => { answer = release; });
  await page.unroute("**/auth/logout");
  await page.route("**/auth/logout", async (route) => {
    await held;
    await route.fulfill({ status: 500, body: "Internal Server Error" });
  });
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("button", { name: "Signing out…" })).toBeDisabled();
  answer();
  await expect(page.getByRole("button", { name: "Try again" })).toBeEnabled();
  await expect(footer(page).getByRole("alert")).toContainText("did not confirm it");

  await page.unroute("**/auth/logout");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { name: "You are signed out" })).toBeVisible();
});

test("an unknown address says so inside the frame and leads back to Home", async ({ page, context }) => {
  await logIn(context, edge);
  await page.goto(`${edge.url}/app/no/such/page`);
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await expect(page.getByRole("main")).toContainText("There is no page at /app/no/such/page.");
  await page.getByRole("link", { name: "Go to Home" }).click();
  await expect(page.getByRole("heading", { name: "Start here" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Home", exact: true })).toHaveAttribute("aria-current", "page");
});
