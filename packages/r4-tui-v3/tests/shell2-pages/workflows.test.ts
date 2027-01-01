/** The Workflows page's rows (2026-12-30): the registered workflows by
 * what they have to do with the session's project. */

import { describe, expect, it } from "bun:test";
import { pickerMatches } from "../../src/shell2/pages/picker";
import { OTHERS_ID, WORKFLOW_GROUPS, projectsOf, shareProject, workflowGroup, workflowPageItems } from "../../src/shell2/pages/workflows";

const CATALOG = {
  workflows: [
    { workflow_name: "picks-track", version: "0.6.1", scope: "user", owner: "me", access: ["project:geo-lab"] },
    { workflow_name: "picks-rebuild", version: "0.1.0", scope: "user", owner: "me", access: ["project:geo-lab", "user:kei"] },
    { workflow_name: "demo-hello", version: "1.0.0", scope: "system" },
    { workflow_name: "scratch", version: "0.1.0", scope: "user", owner: "me", access: [] },
    { workflow_name: "imaging", version: "3.0.0", scope: "user", owner: "me", access: ["project:imaging", "project:geo-lab"] },
    { workflow_name: "fit", version: "1.2.0", scope: "user", owner: "kei", shared: true, access: ["user:me"] },
  ],
};

const placed = (project: string, all = false): string[] => workflowPageItems(CATALOG, project, all).map((one) => `${one.group} ${one.title}`);

describe("workflowGroup", () => {
  it("a workflow shared with the session's project is that project's, whatever else it is", () => {
    expect(workflowGroup({ access: ["project:imaging"], scope: "system", shared: true }, "imaging")).toBe("project");
    expect(workflowGroup({ access: ["project:a", "project:imaging"] }, " imaging ")).toBe("project");
  });

  it("one shared with other projects only is elsewhere; with no project it is the caller's, shared or the system's", () => {
    expect(workflowGroup({ access: ["project:a"], scope: "user" }, "imaging")).toBe("elsewhere");
    expect(workflowGroup({ access: [], scope: "user" }, "imaging")).toBe("yours");
    expect(workflowGroup({ scope: "user", shared: true }, "imaging")).toBe("shared");
    expect(workflowGroup({ scope: "system", access: ["project:a"] }, "imaging")).toBe("system");
  });

  it("a session with no project, or the default one, leaves nothing elsewhere", () => {
    for (const project of ["", "  ", "default"]) {
      expect(shareProject(project)).toBe("");
      expect(workflowGroup({ access: ["project:a"], scope: "user" }, project)).toBe("yours");
    }
  });

  it("reads only `project:` entries of a list; anything else names no project", () => {
    expect(projectsOf({ access: ["user:kei", "project:a", "project:", 3, "circle:x", "project:b\x1b[2J"] })).toEqual(["a", "b␛[2J"]);
    for (const access of [undefined, null, "project:a", { 0: "project:a" }]) expect(projectsOf({ access })).toEqual([]);
  });
});

describe("workflowPageItems", () => {
  it("lists the session's project first and folds the other projects' workflows under one row", () => {
    expect(placed("geo-lab")).toEqual([
      "project imaging",
      "project picks-rebuild",
      "project picks-track",
      "yours scratch",
      "shared fit",
      "system demo-hello",
    ]);
    expect(placed("imaging")).toEqual(["project imaging", "yours scratch", "shared fit", "system demo-hello", "elsewhere 2 workflows folded"]);
  });

  it("the folded row is no workflow, names what it stands for, and Enter on it is told apart by its id", () => {
    const fold = workflowPageItems(CATALOG, "imaging", false).at(-1);
    expect(fold).toMatchObject({ id: OTHERS_ID, extra: true, right: "" });
    expect(fold?.detail).toBe("enter lists them · picks-rebuild, picks-track");
    // A typed name finds the folded workflow's row.
    expect(pickerMatches(fold!, "picks-track")).toBe(true);
  });

  it("listed, a workflow of another project names its projects; the row then folds them away", () => {
    const rows = workflowPageItems(CATALOG, "imaging", true);
    expect(rows.map((one) => `${one.group} ${one.title}`).slice(-3)).toEqual(["elsewhere picks-rebuild", "elsewhere picks-track", "elsewhere 2 workflows listed"]);
    expect(rows.find((one) => one.title === "picks-track")?.right).toBe("geo-lab");
    expect(rows.at(-1)).toMatchObject({ id: OTHERS_ID, detail: "enter folds them away" });
    // The ids are the Library's, so the definition and the run form open from them.
    expect(rows.find((one) => one.title === "imaging")?.id).toBe("workflows:imaging@3.0.0");
  });

  it("with no project nothing is folded", () => {
    expect(placed("")).toEqual(["yours imaging", "yours picks-rebuild", "yours picks-track", "yours scratch", "shared fit", "system demo-hello"]);
  });

  it("every row's group has a heading; a reply of the wrong shape gives []", () => {
    const keys = new Set(WORKFLOW_GROUPS.map((group) => group.key));
    for (const row of workflowPageItems(CATALOG, "imaging", true)) expect(keys.has(row.group)).toBe(true);
    for (const reply of [undefined, null, 3, "x", [], {}, { workflows: "x" }, { workflows: [null, 3, { name: "" }] }]) expect(workflowPageItems(reply, "imaging", false)).toEqual([]);
  });
});
