/**
 * Lane UX-S6c: where a navigation verb goes (plan 2026-11-24 UI-D2). Every
 * verb of the plan's list resolves to a page, Tasks, Sessions or a toast
 * naming the replacement; a verb with arguments is a command.
 */
import { describe, expect, test } from "bun:test";

import {
  LIST_ROUTES,
  PANE_ROUTES,
  VERB_ROUTES,
  navigationRows,
  pageNotYet,
  paneRoute,
  resolveRoute,
  routeWords,
  splitCommand,
} from "../../src/shell2/commands";

/** The navigation verbs UI-D2 names. */
const PLAN_VERBS = ["overview", "research", "tasks", "work", "workflows", "knowledge", "infra", "settings", "loop", "logs", "catalog", "codeview", "sessions"];

describe("resolveRoute", () => {
  test("every navigation verb of the plan resolves to a route", () => {
    for (const verb of PLAN_VERBS) expect(resolveRoute(`/${verb}`)).not.toBeNull();
  });

  test("Tasks: /tasks /work /workflows /team /bg /loop and a bare /workflow graph", () => {
    for (const line of ["/tasks", "/work", "/workflows", "/team", "/bg", "/loop", "/Workflow  graph"]) {
      expect(resolveRoute(line)).toEqual({ kind: "tasks" });
    }
  });

  test("wave-4 join: /workflow graph <id> is the run's DAG viewer (lane UX-S6b)", () => {
    expect(resolveRoute("/workflow graph run-7")).toEqual({ kind: "graph", id: "run-7" });
    expect(resolveRoute("/Workflow  graph  run-7 ")).toEqual({ kind: "graph", id: "run-7" });
    // More than an id is the frozen dispatcher's.
    expect(resolveRoute("/workflow graph run-7 --x")).toBeNull();
  });

  test("wave-4 join: the verbs of lane UX-S6a's pages, /run <name>[@version] with its target", () => {
    expect(resolveRoute("/library")).toEqual({ kind: "page", page: "library" });
    expect(resolveRoute("/compute")).toEqual({ kind: "page", page: "compute" });
    expect(resolveRoute("/models")).toEqual({ kind: "page", page: "models" });
    expect(resolveRoute("/project")).toEqual({ kind: "page", page: "projects" });
    expect(resolveRoute("/projects")).toEqual({ kind: "page", page: "projects" });
    expect(resolveRoute("/run")).toEqual({ kind: "page", page: "run" });
    expect(resolveRoute("/run fit-residuals@1.2.0")).toEqual({ kind: "page", page: "run", target: "fit-residuals@1.2.0" });
    // A verb with arguments stays a command: /project switch, /models x.
    expect(resolveRoute("/project switch alpha")).toBeNull();
    expect(resolveRoute("/models list")).toBeNull();
  });

  test("pages: /settings, /knowledge and /catalog (Library), /infra (Compute), /overview and /status, /logs", () => {
    expect(resolveRoute("/settings")).toEqual({ kind: "page", page: "settings" });
    expect(resolveRoute("/knowledge")).toEqual({ kind: "page", page: "library" });
    expect(resolveRoute("/catalog")).toEqual({ kind: "page", page: "library" });
    expect(resolveRoute("/infra")).toEqual({ kind: "page", page: "compute" });
    expect(resolveRoute("/overview")).toEqual({ kind: "page", page: "status" });
    expect(resolveRoute("/status")).toEqual({ kind: "page", page: "status" });
    expect(resolveRoute("/logs")).toEqual({ kind: "page", page: "log" });
  });

  test("removed panes answer with a toast naming the replacement", () => {
    const research = resolveRoute("/research");
    expect(research?.kind).toBe("toast");
    expect(routeWords(research!)).toContain("^T");
    expect(resolveRoute("/codeview")?.kind).toBe("toast");
  });

  test("help, palette, quit, sessions", () => {
    expect(resolveRoute("/help")).toEqual({ kind: "help" });
    expect(resolveRoute("/help teamup")).toEqual({ kind: "help" });
    expect(resolveRoute("/palette")).toEqual({ kind: "palette" });
    expect(resolveRoute("/quit")).toEqual({ kind: "quit" });
    expect(resolveRoute("/exit")).toEqual({ kind: "quit" });
    expect(resolveRoute("/sessions")).toEqual({ kind: "sessions" });
  });

  test("with arguments a verb is a command for the frozen dispatcher", () => {
    for (const line of ["/loop stop L1", "/sessions resume abc", "/research stop", "/overview json", "/logs 50", "/workflow list"]) {
      expect(resolveRoute(line)).toBeNull();
    }
  });

  test("a line that is not a navigation verb, or not a command, has no route", () => {
    expect(resolveRoute("/teamup list")).toBeNull();
    expect(resolveRoute("/home/me/data.csv has what columns?")).toBeNull();
    expect(resolveRoute("tasks")).toBeNull();
  });
});

describe("splitCommand", () => {
  test("name and arguments; a path is not a command", () => {
    expect(splitCommand("/TeamUp  run x  ")).toEqual({ name: "teamup", args: "run x" });
    expect(splitCommand("/tasks")).toEqual({ name: "tasks", args: "" });
    expect(splitCommand("/home/me/x.csv")).toBeNull();
    expect(splitCommand("/1abc")).toBeNull();
    expect(splitCommand("hello")).toBeNull();
  });
});

describe("panes and list overlays of the frozen code", () => {
  test("every classic pane has a route", () => {
    for (const pane of ["dashboard", "research", "tasks", "work", "knowledge", "infrastructure", "loop", "settings", "sessions", "codeview", "catalog", "term", "logs"]) {
      expect(Object.hasOwn(PANE_ROUTES, pane)).toBe(true);
    }
    expect(paneRoute(PANE_ROUTES, "work")).toEqual({ kind: "tasks" });
  });

  test("every list overlay kind has a route; an unknown one is a toast", () => {
    for (const kind of ["skills", "mcp", "workflow", "changes", "governance", "jobgraph", "sources", "connect"]) {
      expect(Object.hasOwn(LIST_ROUTES, kind)).toBe(true);
    }
    expect(paneRoute(LIST_ROUTES, "nonsense")).toEqual({ kind: "toast", text: "nonsense is not in this preview" });
  });

  test("a page not mounted says which page", () => {
    expect(pageNotYet("compute")).toBe("Compute (/infra) is not in this preview yet");
  });
});

describe("navigationRows (the help page's command rows)", () => {
  test("every verb appears once, grouped by where it goes", () => {
    const rows = navigationRows();
    const verbs = rows.flatMap((row) => row.keys.split(" "));
    expect(verbs.sort()).toEqual(Object.keys(VERB_ROUTES).map((verb) => `/${verb}`).sort());
    const tasks = rows.find((row) => row.action === "Tasks (^T)");
    expect(tasks?.keys).toContain("/workflows");
  });
});
