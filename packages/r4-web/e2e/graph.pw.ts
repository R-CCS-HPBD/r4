/**
 * The Graph page: the graph is shown whole in a frame that follows the page
 * width, its controls have names, and it shows the project of the title bar.
 */

import { expect, test, type Page } from "@playwright/test";
import { logIn, startEdge, type Edge } from "./edge";

const KINDS = ["goal", "hypothesis", "evidence", "paper", "method", "finding", "dataset", "figure", "task", "result"];
const NODES = KINDS.map((kind, index) => ({
  id: `n${index}`, node_type: kind, title: index === 5 ? "rms 0.21 s over 39 stations" : `${kind} ${index}`,
}));
const EDGES = NODES.map((node, index) => ({ from: node.id, to: NODES[(index + 3) % NODES.length].id, label: "supports" }));

const answers = {
  "/gw/knowledge/graph": { project_id: "default", nodes: NODES, edges: EDGES },
  "/gw/projects": { status: "ok", memberships: ["default", "seismo-lab"], projects: [], count: 0 },
};

let edge: Edge;
test.beforeEach(async ({ context }) => {
  edge = await startEdge({ json: answers });
  await logIn(context, edge);
});
test.afterEach(() => edge.close());

const canvas = (page: Page) => page.getByRole("img", { name: /^Knowledge graph of project/ });
const zoom = (page: Page) => page.getByRole("group", { name: "Zoom" });

/** How many painted pixels lie on the outermost 3 px of the canvas: 0 when nothing leaves the frame. */
function paintedAtTheEdge(page: Page): Promise<number> {
  return canvas(page).evaluate((element) => {
    const { width, height } = element as HTMLCanvasElement;
    const pixels = (element as HTMLCanvasElement).getContext("2d")!.getImageData(0, 0, width, height).data;
    let painted = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const atEdge = x < 3 || y < 3 || x >= width - 3 || y >= height - 3;
        if (atEdge && pixels[(y * width + x) * 4 + 3] > 0) painted++;
      }
    }
    return painted;
  });
}

/** The layout pushes nodes apart for a while: wait until the fitted zoom is steady. */
async function settled(page: Page): Promise<string> {
  const label = zoom(page).locator("span");
  let last = "";
  await expect.poll(async () => {
    const before = last;
    last = (await label.textContent()) ?? "";
    return last !== "" && last === before;
  }, { intervals: [1500], timeout: 30_000 }).toBe(true);
  return last;
}

for (const width of [1440, 768, 375]) {
  test(`at ${width} px the graph is whole in its frame and the page fits the width`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${edge.url}/app/graph`);
    await expect(canvas(page)).toBeVisible();
    await expect(page.getByText("10 nodes · 10 edges · project default")).toBeVisible();

    const shown = await settled(page);
    // Ten nodes pushed 200 apart do not fit at full size: the view is zoomed out.
    expect(Number(shown.replace("%", ""))).toBeLessThan(100);
    expect(await paintedAtTheEdge(page)).toBe(0);

    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0);
    const sizes = await canvas(page).evaluate((element) => ({
      canvas: element.getBoundingClientRect().width,
      frame: element.parentElement!.getBoundingClientRect().width,
      drawn: (element as HTMLCanvasElement).width,
    }));
    expect(sizes.canvas).toBeLessThanOrEqual(sizes.frame);
    // Drawn at the size it is shown: a press lands on the node under it.
    expect(sizes.drawn).toBe(Math.round(sizes.canvas) - 2);
  });
}

test("the zoom controls have names; zooming in leaves the frame, Fit brings the graph back", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${edge.url}/app/graph`);
  await expect(canvas(page)).toBeVisible();
  const fitted = await settled(page);

  await zoom(page).getByRole("button", { name: "Zoom in" }).click();
  await zoom(page).getByRole("button", { name: "Zoom in" }).click();
  await zoom(page).getByRole("button", { name: "Zoom in" }).click();
  await zoom(page).getByRole("button", { name: "Zoom in" }).click();
  expect(await paintedAtTheEdge(page)).toBeGreaterThan(0);
  await zoom(page).getByRole("button", { name: "Zoom out" }).click();
  await expect(zoom(page).locator("span")).not.toHaveText(fitted);

  await zoom(page).getByRole("button", { name: "Fit" }).click();
  await expect(zoom(page).locator("span")).toHaveText(fitted);
  expect(await paintedAtTheEdge(page)).toBe(0);
});

test("the graph in words: its nodes by kind, and a legend that names each kind", async ({ page }) => {
  await page.goto(`${edge.url}/app/graph`);
  await expect(canvas(page)).toHaveAccessibleName(
    "Knowledge graph of project default: 10 nodes, 10 edges. The nodes are listed under the graph.",
  );
  await page.getByText("Nodes as a list").click();
  await expect(page.getByRole("listitem").filter({ hasText: "evidence:" })).toHaveText("evidence: evidence 2");
  await expect(page.getByRole("listitem").filter({ hasText: "finding:" })).toContainText("rms 0.21 s over 39 s…");
});

test("the graph is of the title bar's project: one Project field, and the graph follows it", async ({ page }) => {
  const asked: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/gw/knowledge/graph") asked.push(url.searchParams.get("project_id") ?? "");
  });
  await page.goto(`${edge.url}/app/graph`);
  await expect(canvas(page)).toBeVisible();
  await expect(page.getByPlaceholder("project id")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "open" })).toHaveCount(0);
  await expect(page.getByRole("combobox")).toHaveCount(1);

  await page.getByLabel("Project", { exact: true }).selectOption("seismo-lab");
  await expect(page.getByText("10 nodes · 10 edges · project seismo-lab")).toBeVisible();
  expect(asked.at(-1)).toBe("seismo-lab");
  expect(asked[0]).toBe("default");
});

test("a link that names a project selects it for the console, once", async ({ page }) => {
  await page.goto(`${edge.url}/app/graph?project=seismo-lab`);
  await expect(page.getByText("10 nodes · 10 edges · project seismo-lab")).toBeVisible();
  await expect(page.getByLabel("Project", { exact: true })).toHaveValue("seismo-lab");
  // The link changed the project of the whole console: that is said, as a pick is.
  await expect(page.getByRole("banner").getByRole("status")).toHaveText("Showing project seismo-lab.");
  await expect(page).toHaveURL(`${edge.url}/app/graph`);
});
