/**
 * The frame on narrow and wide screens: the pages get out of the way, the
 * page fits the width, and every page stays reachable.
 *
 * Wide tables and the Graph canvas are not covered here: the pages that hold
 * them add their own cases.
 */

import { expect, test, type Page } from "@playwright/test";
import { logIn, startEdge, type Edge } from "./edge";

const answers = {
  "/gw/workflows": { status: "ok", count: 0, workflows: [] },
  "/gw/workflows/executions": { status: "ok", count: 0, executions: [], next_cursor: null },
  "/gw/jobs": { jobs: [] },
};

const NARROW = [
  { width: 375, height: 812 },
  { width: 768, height: 1024 },
];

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

/** Whether the element under the middle of `selector` belongs to the pages. */
function coveredByPages(page: Page, selector: string): Promise<boolean> {
  return page.locator(selector).first().evaluate((element) => {
    element.scrollIntoView({ block: "center" });
    const box = element.getBoundingClientRect();
    const top = document.elementFromPoint(box.left + 4, box.top + box.height / 2);
    return top?.closest("#r4-sidebar, .r4-backdrop, .r4-topbar") != null;
  });
}

const menu = (page: Page) => page.getByRole("button", { name: "Menu" });
const pages = (page: Page) => page.getByRole("navigation", { name: "Pages" });

for (const viewport of NARROW) {
  test.describe(`at ${viewport.width} px`, () => {
    test.use({ viewport });

    test("Home fits the width and shows where to start", async ({ page }) => {
      await page.goto(`${edge.url}/app/`);
      await expect(page.getByRole("heading", { name: "Start here" })).toBeVisible();
      await expect(page.getByRole("main").getByRole("link", { name: "Workflows" })).toBeInViewport();
      expect(await overflow(page)).toBe(0);
      await expect(pages(page)).toBeHidden();
    });

    test("the run form fits the width and the pages do not lie over its fields", async ({ page }) => {
      await page.goto(`${edge.url}/app/media`);
      await expect(page.getByRole("heading", { name: "Run a workflow" })).toBeVisible();
      expect(await overflow(page)).toBe(0);
      expect(await coveredByPages(page, "#project-selector")).toBe(false);
      for (const label of ["Workflow name", "Input parameters (JSON)"]) {
        const field = page.getByLabel(label, { exact: true });
        await field.scrollIntoViewIfNeeded();
        const box = (await field.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
        const under = await field.evaluate((element) => {
          const { left, top, height } = element.getBoundingClientRect();
          const hit = document.elementFromPoint(left + 4, top + height / 2);
          return hit === element ? "" : `${hit?.tagName}.${hit?.className} top=${top}`;
        });
        expect(`${label}: ${under}`).toBe(`${label}: `);
      }
    });

    test("Menu opens the pages; a page can be chosen, and the pages close", async ({ page }) => {
      await page.goto(`${edge.url}/app/`);
      await expect(menu(page)).toHaveAttribute("aria-expanded", "false");
      await menu(page).click();
      await expect(menu(page)).toHaveAttribute("aria-expanded", "true");
      await expect(pages(page)).toBeVisible();
      await expect(pages(page).getByRole("link", { name: "Home" })).toBeFocused();

      await pages(page).getByRole("link", { name: "Jobs" }).click();
      await expect(page.getByRole("heading", { name: "Jobs", level: 1 })).toBeVisible();
      await expect(pages(page)).toBeHidden();
      await expect(menu(page)).toHaveAttribute("aria-expanded", "false");
    });

    test("Escape and a click beside the pages close them; closed, they are not tabbed through", async ({ page }) => {
      await page.goto(`${edge.url}/app/`);
      await menu(page).click();
      await page.keyboard.press("Escape");
      await expect(pages(page)).toBeHidden();
      await expect(menu(page)).toBeFocused();

      await menu(page).click();
      await expect(pages(page)).toBeVisible();
      await page.mouse.click(viewport.width - 20, viewport.height / 2);
      await expect(pages(page)).toBeHidden();

      await menu(page).focus();
      await page.keyboard.press("Tab");
      const inPages = await page.evaluate(() => document.activeElement?.closest("#r4-sidebar") != null);
      expect(inPages).toBe(false);
    });

    test("focus that leaves the open pages closes them: no focused control lies under them", async ({ page }) => {
      await page.goto(`${edge.url}/app/`);
      await menu(page).click();
      await page.getByRole("button", { name: "Sign out" }).focus();
      await page.keyboard.press("Tab");
      await expect(pages(page)).toBeHidden();
      await expect(menu(page)).toHaveAttribute("aria-expanded", "false");
      const focused = await page.evaluate(() => {
        const element = document.activeElement!;
        const box = element.getBoundingClientRect();
        const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return { inPage: element.closest(".r4-content") != null, seen: top === element || element.contains(top) };
      });
      expect(focused).toEqual({ inPage: true, seen: true });

      // Backwards, out of the first page: the Menu button, in sight again.
      await menu(page).click();
      await expect(pages(page).getByRole("link", { name: "Home" })).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(pages(page)).toBeHidden();
      await expect(menu(page)).toBeFocused();
    });

    test("Sign out from the Menu closes the pages: what says so, and Sign in, are in sight", async ({ page }) => {
      await page.goto(`${edge.url}/app/jobs`);
      await menu(page).click();
      await page.getByRole("button", { name: "Sign out" }).click();
      const heading = page.getByRole("heading", { name: "You are signed out" });
      await expect(heading).toBeFocused();
      await expect(pages(page)).toBeHidden();
      await expect(menu(page)).toHaveAttribute("aria-expanded", "false");
      await expect(heading).toBeInViewport();
      await expect(page.getByRole("link", { name: "Sign in" })).toBeInViewport();
      expect(await coveredByPages(page, ".r4-signedout h1")).toBe(false);
      expect(await coveredByPages(page, ".r4-signedout a")).toBe(false);
    });

    test("a short page is no taller than the window under the top bar", async ({ page }) => {
      await page.goto(`${edge.url}/app/no/such/page`);
      await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
      const taller = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
      expect(taller).toBe(0);
    });
  });
}

test.describe("at 1440 px", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("the pages are beside the page, with no Menu button", async ({ page }) => {
    await page.goto(`${edge.url}/app/`);
    await expect(pages(page)).toBeVisible();
    await expect(menu(page)).toBeHidden();
    await expect(pages(page).getByRole("link", { name: "Jobs" })).toBeVisible();
    const header = (await page.getByRole("banner").boundingBox())!;
    expect(header.x).toBe(220);
    expect(await overflow(page)).toBe(0);
  });
});
