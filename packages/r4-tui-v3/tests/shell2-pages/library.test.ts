/** The Library page's rows (task ux-s6a-03, src/shell2/pages/library.ts). */

import { describe, expect, it } from "bun:test";
import { knowledgeItems, libraryItems, mcpItems, skillItems, workflowItems, workflowOf } from "../../src/shell2/pages/library";


const WORKFLOWS = {
  workflows: [
    { workflow_name: "video-ai", name: "ignored", description: "detect and track", version: "2.0.0", scope: "project", shared: false },
    { name: "fit-residuals", description: "fit a line\nto the picks", scope: "private", shared: true },
    { workflow_name: "", name: "" },
    "not an object",
    null,
    { workflow_name: "fit-residuals", description: "duplicate, dropped" },
  ],
  count: 3,
};

describe("workflowItems", () => {
  it("one row per workflow, sorted by title, with version and sharing", () => {
    expect(workflowItems(WORKFLOWS)).toEqual([
      { id: "workflows:fit-residuals", group: "workflows", title: "fit-residuals", detail: "fit a line to the picks", right: "shared" },
      { id: "workflows:video-ai@2.0.0", group: "workflows", title: "video-ai", detail: "v2.0.0 · detect and track", right: "project" },
    ]);
  });

  it("a reply of the wrong shape gives no rows", () => {
    for (const reply of [undefined, null, 3, "x", [], {}, { workflows: "x" }, { workflows: {} }]) expect(workflowItems(reply)).toEqual([]);
  });

  it("text fields that are not strings are empty", () => {
    expect(workflowItems({ workflows: [{ workflow_name: "a", description: 5, scope: ["x"], version: 2 }] })).toEqual([
      { id: "workflows:a", group: "workflows", title: "a", detail: "", right: "" },
    ]);
  });

  it("sorts by code units, not by locale", () => {
    const titles = workflowItems({ workflows: [{ name: "b" }, { name: "B" }, { name: "a" }] }).map((one) => one.title);
    expect(titles).toEqual(["B", "a", "b"]);
  });

  it("control characters are made visible", () => {
    const [row] = workflowItems({ workflows: [{ name: "x\x1b[2J" }] });
    expect(row?.title).not.toContain("\x1b");
  });
});

describe("skillItems", () => {
  it("active skills are done, others waiting; source and tool count on the right", () => {
    const reply = {
      skills: [
        { name: "residual-report", description: "report", source: "project", active: false, tools: [] },
        { name: "code", description: "run code", source: "builtin", active: true, tools: ["a", "b"] },
        { name: "one", source: "", active: true, tools: ["a"] },
      ],
    };
    expect(skillItems(reply)).toEqual([
      // 2026-12-24 (audit L1): every skill row offers `.` (activate / deactivate).
      { id: "skills:code", group: "skills", title: "code", state: "done", detail: "run code", right: "builtin · 2 tools", actions: ["toggle"] },
      { id: "skills:one", group: "skills", title: "one", state: "done", detail: "", right: "1 tool", actions: ["toggle"] },
      { id: "skills:residual-report", group: "skills", title: "residual-report", state: "waiting", detail: "report", right: "project", actions: ["toggle"] },
    ]);
  });

  it("wrong shapes", () => {
    expect(skillItems({ skills: null })).toEqual([]);
    expect(skillItems({ skills: [{ description: "no name" }] })).toEqual([]);
  });
});

describe("mcpItems", () => {
  it("state from enabled and status; local and registry rows with one name are two rows", () => {
    const reply = {
      servers: [
        { name: "files", status: "connected", source: "user-config", description: "local files" },
        { name: "files", status: "Error", source: "registry", hint: "restart it" },
        { name: "web", status: "connected", source: "registry", enabled: false },
        { name: "aaa", status: "starting", source: "registry" },
      ],
    };
    expect(mcpItems(reply)).toEqual([
      { id: "mcp:registry/aaa", group: "mcp", title: "aaa", state: "waiting", detail: "", right: "starting" },
      // 2026-12-24 (audit L3): only the user's own server can be switched.
      { id: "mcp:user-config/files", group: "mcp", title: "files", state: "done", detail: "local files", right: "connected", actions: ["toggle"] },
      { id: "mcp:registry/files", group: "mcp", title: "files", state: "failed", detail: "restart it", right: "Error" },
      { id: "mcp:registry/web", group: "mcp", title: "web", state: "stopped", detail: "", right: "connected" },
    ]);
  });

  it("wrong shapes", () => {
    expect(mcpItems({ servers: "x" })).toEqual([]);
    expect(mcpItems(undefined)).toEqual([]);
  });
});

describe("knowledgeItems", () => {
  it("patterns first, then lessons, in the order given", () => {
    const reply = {
      stats: { patterns: 1, lessons: 2 },
      patterns: [{ id: "p1", title: "batch the picks", pattern_type: "workflow", confidence: 0.8251 }],
      lessons: [
        { id: "l2", lesson: "check units", category: "data" },
        { id: "l1", lesson: "pin the version", category: "" },
      ],
    };
    expect(knowledgeItems(reply)).toEqual([
      { id: "knowledge:pattern:p1", group: "knowledge", title: "batch the picks", detail: "workflow", right: "confidence 0.83" },
      { id: "knowledge:lesson:l2", group: "knowledge", title: "check units", detail: "data", right: "" },
      { id: "knowledge:lesson:l1", group: "knowledge", title: "pin the version", detail: "", right: "" },
    ]);
  });

  it("a confidence that is not a finite number is left out", () => {
    const reply = { patterns: [{ id: "p", title: "t", confidence: "high" }, { id: "q", title: "u", confidence: Number.NaN }] };
    expect(knowledgeItems(reply).map((one) => one.right)).toEqual(["", ""]);
  });

  it("wrong shapes", () => {
    expect(knowledgeItems({})).toEqual([]);
    expect(knowledgeItems({ patterns: 1, lessons: "x" })).toEqual([]);
  });
});

describe("libraryItems", () => {
  it("concatenates the groups in order; an undefined reply gives nothing", () => {
    const items = libraryItems({
      skills: undefined,
      mcp: { servers: [{ name: "m", status: "ok", source: "s" }] },
      knowledge: { lessons: [{ id: "1", lesson: "l" }] },
    });
    expect(items.map((one) => one.id)).toEqual(["mcp:s/m", "knowledge:lesson:1"]);
    expect(libraryItems({})).toEqual([]);
  });
});

describe("workflowOf", () => {
  it("splits at the last @", () => {
    expect(workflowOf("workflows:fit@1.2.0")).toEqual({ name: "fit", version: "1.2.0" });
    expect(workflowOf("workflows:fit")).toEqual({ name: "fit", version: "" });
    expect(workflowOf("workflows:a@b@2")).toEqual({ name: "a@b", version: "2" });
  });

  it("other ids are null", () => {
    expect(workflowOf("skills:fit")).toBeNull();
    expect(workflowOf("workflows:")).toBeNull();
    expect(workflowOf("workflows:@1")).toBeNull();
    expect(workflowOf("")).toBeNull();
  });
});
