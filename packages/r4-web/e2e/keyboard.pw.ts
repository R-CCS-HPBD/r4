/**
 * The keyboard's way through the console, and what marks where one is: the
 * link past the pages, the focus after a page is chosen, the tabs of
 * Workflows, and controls that look like the console's own.
 */

import { expect, test, type Locator, type Page } from "@playwright/test";
import { BUCKET, logIn, SOURCE_KEY, startEdge, type Edge } from "./edge";

const answers = {
  "/gw/workflows": { status: "ok", count: 0, workflows: [] },
  "/gw/workflows/executions": { status: "ok", count: 0, executions: [], next_cursor: null },
  "/gw/jobs": { jobs: [] },
  "/gw/companion/sessions": { snapshots: [], count: 0 },
};

let edge: Edge;

test.use({ viewport: { width: 1440, height: 900 } });
test.beforeEach(async ({ context }) => {
  edge = await startEdge({ json: answers });
  await logIn(context, edge);
});
test.afterEach(() => edge.close());

const tab = (page: Page, name: string) => page.getByRole("tab", { name, exact: true });

/** What the focused element is called, as a person would name it. */
function focusedName(page: Page): Promise<string> {
  return page.evaluate(() => {
    const element = document.activeElement as HTMLElement;
    const label = element.id ? document.querySelector(`label[for="${element.id}"]`)?.textContent : null;
    return (label ?? element.getAttribute("aria-label") ?? element.textContent ?? "").trim();
  });
}

function look(control: Locator) {
  return control.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      background: style.backgroundColor,
      color: style.color,
      weight: style.fontWeight,
      bar: style.borderBottomColor,
    };
  });
}

/** The browser's own light controls: none of these inside the dark console. */
const BROWSER_LIGHT = ["rgb(239, 239, 239)", "rgb(255, 255, 255)", "rgb(233, 233, 237)", "rgba(0, 0, 0, 0)"];

test("the first stop is a link past the pages; from it the page is two stops away", async ({ page }) => {
  await page.goto(`${edge.url}/app/media`);
  await expect(tab(page, "Run and project bucket")).toBeVisible();

  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: "Skip to content" });
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport();

  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  expect(await focusedName(page)).toBe("Project");
  await page.keyboard.press("Tab");
  await expect(tab(page, "Run and project bucket")).toBeFocused();
  // One stop for the tabs, then the form.
  await page.keyboard.press("Tab");
  expect(await focusedName(page)).toBe("Workflow name");
});

test("a page chosen from the pages takes the focus: the next stops are its own", async ({ page }) => {
  await page.goto(`${edge.url}/app/`);
  const sessions = page.getByRole("navigation", { name: "Pages" }).getByRole("link", { name: "Sessions" });
  await sessions.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Sessions", level: 1 })).toBeVisible();

  await page.keyboard.press("Tab");
  expect(await focusedName(page)).toBe("Project");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Refresh" })).toBeFocused();
});

test("the selected tab is marked by more than colour, and the arrow keys choose a tab", async ({ page }) => {
  await page.goto(`${edge.url}/app/media`);
  const run = tab(page, "Run and project bucket");
  const local = tab(page, "This computer");
  const sources = tab(page, "Sources");
  await expect(run).toHaveAttribute("aria-selected", "true");

  const [chosen, other] = [await look(run), await look(local)];
  expect(Number(chosen.weight)).toBeGreaterThan(Number(other.weight));
  expect(chosen.bar).not.toBe(other.bar);
  expect(chosen.background).not.toBe(other.background);

  await run.focus();
  await page.keyboard.press("ArrowRight");
  await expect(local).toBeFocused();
  await expect(local).toHaveAttribute("aria-selected", "true");
  await expect(run).toHaveAttribute("aria-selected", "false");
  await expect(page.locator("#media-local-panel")).toBeVisible();
  await expect(page.locator("#media-run-panel")).toBeHidden();
  expect(Number((await look(local)).weight)).toBeGreaterThan(Number((await look(run)).weight));

  await page.keyboard.press("End");
  await expect(sources).toBeFocused();
  await expect(sources).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowRight");
  await expect(run).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(sources).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Home");
  await expect(run).toHaveAttribute("aria-selected", "true");
});

test("an arrow held with a modifier is left to the browser: Alt+Left stays Back, the tab does not change", async ({ page }) => {
  await page.goto(`${edge.url}/app/media`);
  const sources = tab(page, "Sources");
  await tab(page, "Run and project bucket").focus();
  await page.keyboard.press("End");
  await expect(sources).toBeFocused();
  // Sent to the tab itself: a real Alt+Left would leave the page where it is Back.
  const prevented = (modifier: string) => sources.evaluate((element, held) => !element.dispatchEvent(
    new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true, [held]: true }),
  ), modifier);
  for (const modifier of ["altKey", "metaKey", "ctrlKey", "shiftKey"]) {
    expect(await prevented(modifier), modifier).toBe(false);
    await expect(sources).toHaveAttribute("aria-selected", "true");
  }
  await page.keyboard.press("ArrowLeft");
  await expect(tab(page, "This computer")).toHaveAttribute("aria-selected", "true");
});

test("the 'This computer' tab is part of the page: one title, one main area, one Project", async ({ page }) => {
  await page.goto(`${edge.url}/app/media`);
  await tab(page, "This computer").click();
  await expect(page.getByText("Choose a folder on this computer.")).toBeVisible();
  await expect(page.locator("h1")).toHaveCount(1);
  await expect(page.locator("main")).toHaveCount(1);
  await expect(page.locator("#project-selector")).toHaveCount(1);
  await expect(page.getByLabel("Project", { exact: true })).toHaveCount(1);
  await expect(page.getByLabel("Project Project")).toHaveCount(0);
});

test("controls of a page look like the console's, not the browser's", async ({ page }) => {
  await page.goto(`${edge.url}/app/media`);
  const refresh = await look(page.getByRole("button", { name: "Refresh recent runs" }));
  expect(BROWSER_LIGHT).not.toContain(refresh.background);
  expect(refresh.color).not.toBe("rgb(0, 0, 0)");

  await tab(page, "This computer").click();
  const chooser = page.locator('#media-local-panel input[type="file"]');
  const button = await chooser.evaluate((element) => {
    const style = getComputedStyle(element, "::file-selector-button");
    return { background: style.backgroundColor, color: style.color };
  });
  expect(BROWSER_LIGHT).not.toContain(button.background);
  expect(button.color).not.toBe("rgb(0, 0, 0)");

  await page.goto(`${edge.url}/app/media/review?bucket=${BUCKET}&key=${encodeURIComponent(SOURCE_KEY)}&execution_id=exec-1`);
  for (const control of [page.getByLabel("Review notes"), page.getByRole("button", { name: "Save review to server" })]) {
    const seen = await look(control);
    expect(BROWSER_LIGHT).not.toContain(seen.background);
    expect(seen.color).not.toBe("rgb(0, 0, 0)");
  }
});

test("a reviewed file has a way back to its run", async ({ page }) => {
  await page.goto(`${edge.url}/app/media/review?bucket=${BUCKET}&key=${encodeURIComponent(SOURCE_KEY)}&execution_id=exec-1`);
  await page.getByRole("link", { name: "Back to run exec-1" }).click();
  await expect(page).toHaveURL(`${edge.url}/app/media?execution=exec-1`);
  await expect(page.getByRole("heading", { name: "Workflows and outputs", level: 1 })).toBeVisible();
});
