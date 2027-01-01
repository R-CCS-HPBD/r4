/**
 * The project of the pages: chosen from the person's projects in the title
 * bar, said when it changes, and followed by the lists on screen.
 */

import { expect, test, type Page } from "@playwright/test";
import { logIn, startEdge, type Edge } from "./edge";

const JOBS = { jobs: [{ job_id: "job-fixture0001", job_type: "workflow", status: "running", project_id: "default" }] };
const PROJECTS = {
  status: "ok",
  memberships: ["default", "seismo-lab"],
  projects: [{ project_id: "seismo-lab", name: "Seismology lab", owner_id: "demo", status: "active" }],
  count: 1,
};
const LISTS = {
  "/gw/jobs": JOBS,
  "/gw/companion/sessions": { snapshots: [], count: 0 },
  "/gw/knowledge/graph": { nodes: [], edges: [] },
};

let edge: Edge;
test.afterEach(() => edge.close());

async function open(page: Page, json: Record<string, unknown>, path: string) {
  edge = await startEdge({ json });
  await logIn(page.context(), edge);
  const asked: Array<{ path: string; project: string | undefined }> = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/gw/")) asked.push({ path: url.pathname, project: request.headers()["x-project-id"] });
  });
  await page.goto(`${edge.url}/app${path}`);
  return asked;
}

const picker = (page: Page) => page.getByLabel("Project", { exact: true });
const projectsOf = (asked: Array<{ path: string; project: string | undefined }>, path: string) =>
  asked.filter((request) => request.path === path).map((request) => request.project);

test("the project is picked from the person's projects; the change is said and the list follows it", async ({ page }) => {
  const asked = await open(page, { ...LISTS, "/gw/projects": PROJECTS }, "/jobs");
  await expect(page.getByText("job-fixture0001")).toBeVisible();
  await expect(picker(page)).toHaveJSProperty("tagName", "SELECT");
  await expect(picker(page)).toHaveValue("default");
  await expect(picker(page).locator("option")).toHaveText(["default", "Seismology lab (seismo-lab)"]);
  // The list of projects is the person's: it is asked for without naming one.
  expect(projectsOf(asked, "/gw/projects")).toEqual([undefined]);
  expect(projectsOf(asked, "/gw/jobs")).toEqual(["default"]);

  await picker(page).selectOption("seismo-lab");
  await expect(page.getByRole("banner").getByRole("status")).toHaveText("Showing project seismo-lab.");
  await expect.poll(() => projectsOf(asked, "/gw/jobs")).toEqual(["default", "seismo-lab"]);

  await page.reload();
  await expect(picker(page)).toHaveValue("seismo-lab");
  await expect.poll(() => projectsOf(asked, "/gw/jobs").at(-1)).toBe("seismo-lab");
});

const FOLLOWERS = [
  { page: "/models", list: "/gw/models" },
  { page: "/endpoints", list: "/gw/endpoints" },
  { page: "/assets", list: "/gw/assets/" },
  { page: "/sessions", list: "/gw/companion/sessions" },
];
for (const follower of FOLLOWERS) {
  test(`${follower.page} follows the project too`, async ({ page }) => {
    const asked = await open(page, { ...LISTS, "/gw/projects": PROJECTS }, follower.page);
    await expect.poll(() => projectsOf(asked, follower.list)).toEqual(["default"]);
    await picker(page).selectOption("seismo-lab");
    await expect(page.getByRole("banner").getByRole("status")).toHaveText("Showing project seismo-lab.");
    await expect.poll(() => projectsOf(asked, follower.list)).toEqual(["default", "seismo-lab"]);
  });
}

const RUNS = {
  executions: [{ execution_id: "exec-default-1", workflow_name: "locate", status: "completed", created_at: "2026-12-29T03:00:00Z" }],
  next_cursor: null,
};
const WORKFLOWS = { workflows: [{ name: "locate", version: "1.0.0", description: "Locate events" }] };

test("Workflows follows the project: its runs and workflows are asked again, the earlier project's leave", async ({ page }) => {
  const asked = await open(page, {
    ...LISTS,
    "/gw/projects": PROJECTS,
    "/gw/workflows": WORKFLOWS,
    "/gw/workflows/executions": RUNS,
  }, "/media");
  await expect(page.getByRole("button", { name: /exec-default-1/ })).toBeVisible();
  expect(projectsOf(asked, "/gw/workflows/executions")).toEqual(["default"]);
  expect(projectsOf(asked, "/gw/workflows")).toEqual(["default"]);
  const runId = page.getByLabel("Run id", { exact: true });
  await runId.fill("exec-default-1");
  await page.getByLabel("Workflow name").fill("locate");

  await picker(page).selectOption("seismo-lab");
  await expect(page.getByRole("banner").getByRole("status")).toHaveText("Showing project seismo-lab.");
  await expect.poll(() => projectsOf(asked, "/gw/workflows/executions")).toEqual(["default", "seismo-lab"]);
  await expect.poll(() => projectsOf(asked, "/gw/workflows")).toEqual(["default", "seismo-lab"]);
  // The run id belonged to the earlier project; what was typed for a new run stays.
  await expect(runId).toHaveValue("");
  await expect(page.getByLabel("Workflow name")).toHaveValue("locate");
});

test("without the list the typed field is there from the start of the next page: it does not change kind", async ({ page }) => {
  await open(page, LISTS, "/jobs");
  await expect(picker(page)).toHaveJSProperty("tagName", "INPUT");
  // Each new page asks for the list again; hold that answer to see what is shown meanwhile.
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/gw/projects", async (route) => {
    await held;
    await route.continue();
  });
  await page.getByRole("navigation").getByRole("link", { name: "Sessions" }).click();
  await expect(page.getByRole("heading", { name: "Sessions", level: 1 })).toBeVisible();
  await expect(picker(page)).toHaveJSProperty("tagName", "INPUT");
  release();
  await expect(picker(page)).toHaveJSProperty("tagName", "INPUT");
});

test("a saved project that is not one of the person's stays selected and is marked", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("r4_project_id", "my-project"));
  await open(page, { ...LISTS, "/gw/projects": PROJECTS }, "/jobs");
  await expect(picker(page).locator("option")).toHaveText([
    "my-project (not in your projects)", "default", "Seismology lab (seismo-lab)",
  ]);
  await expect(picker(page)).toHaveValue("my-project");
});

test("without the list the project is typed: taken on Enter, not per key; an empty field is refused", async ({ page }) => {
  const asked = await open(page, LISTS, "/jobs");
  await expect(page.getByText("job-fixture0001")).toBeVisible();
  await expect(picker(page)).toHaveJSProperty("tagName", "INPUT");
  await expect(page.getByRole("banner")).toContainText("Project list unavailable: type a project id, then press Enter.");

  await picker(page).fill("seismo-lab");
  await expect(page.getByRole("banner").getByRole("status")).toHaveText("");
  expect(projectsOf(asked, "/gw/jobs")).toEqual(["default"]);

  await picker(page).press("Enter");
  await expect(page.getByRole("banner").getByRole("status")).toHaveText("Showing project seismo-lab.");
  await expect.poll(() => projectsOf(asked, "/gw/jobs")).toEqual(["default", "seismo-lab"]);

  await picker(page).fill("");
  await picker(page).press("Enter");
  await expect(page.getByRole("banner").getByRole("alert")).toHaveText("Project cannot be empty: still showing project seismo-lab.");
  await expect(picker(page)).toHaveValue("seismo-lab");
  expect(await page.evaluate(() => localStorage.getItem("r4_project_id"))).toBe("seismo-lab");
  expect(projectsOf(asked, "/gw/jobs")).toEqual(["default", "seismo-lab"]);

  // Leaving the field takes what was typed, as Enter does.
  await picker(page).fill("default");
  await page.getByRole("heading", { name: "Jobs", level: 1 }).click();
  await expect(page.getByRole("banner").getByRole("status")).toHaveText("Showing project default.");
});

for (const width of [375, 768]) {
  test(`at ${width} px the title bar with the project list fits the width`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await open(page, { ...LISTS, "/gw/projects": PROJECTS }, "/jobs");
    await expect(picker(page)).toBeVisible();
    await picker(page).selectOption("seismo-lab");
    await expect(page.getByRole("banner").getByRole("status")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0);
  });
}
