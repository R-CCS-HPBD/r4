/**
 * Lane UX-S6c: where a navigation verb goes (plan 2026-11-24 UI-D2). Every
 * verb of the plan's list resolves to a page, Tasks, Sessions or a toast
 * naming the replacement; a verb with arguments is a command.
 *
 * Shell2 parity (2026-12-04, lane L2): aliases canonicalize through the
 * manifest (S4), `/endpoint` and `/health` route to pages (S5, CN6),
 * `/knowledge` is the frozen command again (S19), `/tab`, `/new`,
 * `/resume <id>`, `/undo`, `/rewind` route (S12, S13, C4, C5), a bare
 * `/workflow graph` is the newest run's DAG (D3), `/?` is help (S7).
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
import { TAB_TOAST, canonicalCommand, canonicalLine } from "../../src/shell2/commands/routes";

/** The navigation verbs UI-D2 names (`/knowledge` left the list: S19). */
const PLAN_VERBS = ["overview", "research", "tasks", "work", "workflows", "infra", "settings", "loop", "logs", "catalog", "codeview", "sessions"];

describe("resolveRoute", () => {
  test("every navigation verb of the plan resolves to a route", () => {
    for (const verb of PLAN_VERBS) expect(resolveRoute(`/${verb}`)).not.toBeNull();
  });

  test("Tasks: /tasks /work /workflows /team /bg /loop", () => {
    for (const line of ["/tasks", "/work", "/workflows", "/team", "/bg", "/loop"]) {
      expect(resolveRoute(line)).toEqual({ kind: "tasks" });
    }
  });

  test("wave-4 join: /workflow graph <id> is the run's DAG viewer (lane UX-S6b)", () => {
    expect(resolveRoute("/workflow graph run-7")).toEqual({ kind: "graph", id: "run-7" });
    expect(resolveRoute("/Workflow  graph  run-7 ")).toEqual({ kind: "graph", id: "run-7" });
    // More than an id is the frozen dispatcher's.
    expect(resolveRoute("/workflow graph run-7 --x")).toBeNull();
  });

  test("D3: a bare /workflow graph is the newest run's DAG (id ''), no longer Tasks", () => {
    expect(resolveRoute("/workflow graph")).toEqual({ kind: "graph", id: "" });
    expect(resolveRoute("/Workflow  graph ")).toEqual({ kind: "graph", id: "" });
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

  test("pages: /settings, /catalog (Library), /infra (Compute), /overview and /status, /logs", () => {
    expect(resolveRoute("/settings")).toEqual({ kind: "page", page: "settings" });
    expect(resolveRoute("/catalog")).toEqual({ kind: "page", page: "library" });
    expect(resolveRoute("/infra")).toEqual({ kind: "page", page: "compute" });
    expect(resolveRoute("/overview")).toEqual({ kind: "page", page: "status" });
    expect(resolveRoute("/status")).toEqual({ kind: "page", page: "status" });
    expect(resolveRoute("/logs")).toEqual({ kind: "page", page: "log" });
  });

  test("S19: a bare /knowledge (and /kb) is the frozen knowledge command again, not the Library", () => {
    expect(resolveRoute("/knowledge")).toBeNull();
    expect(resolveRoute("/kb")).toBeNull();
    expect(resolveRoute("/library")).toEqual({ kind: "page", page: "library" });
  });

  test("S5: a bare /endpoint or /endpoints is Compute; with arguments a command", () => {
    expect(resolveRoute("/endpoint")).toEqual({ kind: "page", page: "compute" });
    expect(resolveRoute("/endpoints")).toEqual({ kind: "page", page: "compute" });
    expect(resolveRoute("/endpoint list")).toBeNull();
  });

  test("CN6: a bare /health is the status page; /health <args> is the frozen command", () => {
    expect(resolveRoute("/health")).toEqual({ kind: "page", page: "status" });
    expect(resolveRoute("/health --json")).toBeNull();
  });

  test("removed panes answer with a toast naming the replacement", () => {
    const research = resolveRoute("/research");
    expect(research?.kind).toBe("toast");
    expect(routeWords(research!)).toContain("^T");
    expect(resolveRoute("/codeview")?.kind).toBe("toast");
  });

  test("help, palette, quit, sessions; /help <topic> carries the topic", () => {
    expect(resolveRoute("/help")).toEqual({ kind: "help" });
    expect(resolveRoute("/help teamup")).toEqual({ kind: "help", topic: "teamup" });
    expect(resolveRoute("/palette")).toEqual({ kind: "palette" });
    expect(resolveRoute("/quit")).toEqual({ kind: "quit" });
    expect(resolveRoute("/exit")).toEqual({ kind: "quit" });
    expect(resolveRoute("/q")).toEqual({ kind: "quit" });
    expect(resolveRoute("/sessions")).toEqual({ kind: "sessions" });
  });

  test("S7: /? and /? <topic> are help (they used to go to the model as prose)", () => {
    expect(resolveRoute("/?")).toEqual({ kind: "help" });
    expect(resolveRoute("/? theme")).toEqual({ kind: "help", topic: "theme" });
    expect(resolveRoute("/h")).toEqual({ kind: "help" });
    expect(resolveRoute("/?x")).toBeNull();
  });

  test("S4: aliases route as their command", () => {
    expect(resolveRoute("/model")).toEqual(resolveRoute("/models"));
    expect(resolveRoute("/model")).toEqual({ kind: "page", page: "models" });
    expect(resolveRoute("/teams")).toEqual({ kind: "tasks" });
    expect(resolveRoute("/commands")).toEqual({ kind: "palette" });
    expect(resolveRoute("/terminal")).toEqual(resolveRoute("/term"));
    expect(resolveRoute("/git")).toEqual(resolveRoute("/codeview"));
    expect(resolveRoute("/codereview")).toEqual(resolveRoute("/codeview"));
    expect(resolveRoute("/resume")).toEqual({ kind: "sessions" });
    // A row's own name wins over another row's alias: /teamup stays its command.
    expect(resolveRoute("/teamup")).toBeNull();
  });

  test("S12: /tab is Sessions, /tab new and /new a new session, any other /tab verb a toast", () => {
    expect(resolveRoute("/tab")).toEqual({ kind: "sessions" });
    expect(resolveRoute("/tab new")).toEqual({ kind: "new-session" });
    expect(resolveRoute("/new")).toEqual({ kind: "new-session" });
    for (const line of ["/tab close", "/tab next", "/tab 2", "/tab reopen"]) {
      expect(resolveRoute(line)).toEqual({ kind: "toast", text: TAB_TOAST });
    }
  });

  test("S13: /sessions resume <id> and /resume <id> resume that session", () => {
    expect(resolveRoute("/sessions resume abc")).toEqual({ kind: "resume", id: "abc" });
    expect(resolveRoute("/resume abc")).toEqual({ kind: "resume", id: "abc" });
    expect(resolveRoute("/sessions list")).toBeNull();
  });

  test("C5: /undo and /rewind route (the host runs them, or the frozen code does)", () => {
    expect(resolveRoute("/undo")).toEqual({ kind: "undo" });
    expect(resolveRoute("/rewind")).toEqual({ kind: "rewind" });
  });

  test("with arguments a verb is a command for the frozen dispatcher", () => {
    for (const line of ["/loop stop L1", "/research stop", "/overview json", "/logs 50", "/workflow list"]) {
      expect(resolveRoute(line)).toBeNull();
    }
  });

  test("a line that is not a navigation verb, or not a command, has no route", () => {
    expect(resolveRoute("/teamup list")).toBeNull();
    expect(resolveRoute("/home/me/data.csv has what columns?")).toBeNull();
    expect(resolveRoute("tasks")).toBeNull();
    expect(resolveRoute("/constructor")).toBeNull();
    expect(resolveRoute("/__proto__")).toBeNull();
  });
});

describe("canonical names (S4)", () => {
  test("an alias becomes its command; the manifest's canon prefixes its arguments", () => {
    expect(canonicalLine("/model fixture-model")).toBe("/models fixture-model");
    expect(canonicalLine("/kb status")).toBe("/knowledge status");
    expect(canonicalLine("/resume abc")).toBe("/sessions resume abc");
    expect(canonicalLine("/gov")).toBe("/governance");
    expect(canonicalLine("/endpoints up")).toBe("/endpoint up");
    expect(canonicalCommand({ name: "ckpt", args: "list" })).toEqual({ name: "checkpoint", args: "list" });
  });

  test("a command, a row's own name, or a path stays as typed", () => {
    expect(canonicalLine("/models  x")).toBe("/models  x");
    expect(canonicalLine("/teamup list")).toBe("/teamup list");
    expect(canonicalLine("/home/me/x.csv")).toBe("/home/me/x.csv");
    expect(canonicalLine("/constructor")).toBe("/constructor");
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

  test("an unknown list overlay is a toast", () => {
    expect(paneRoute(LIST_ROUTES, "nonsense")).toEqual({ kind: "toast", text: "nonsense is not in this preview" });
  });

  test("a page not mounted says which page", () => {
    expect(pageNotYet("compute")).toBe("Compute (/infra) is not in this preview yet");
    expect(pageNotYet("library")).toBe("the Library (/library) is not in this preview yet");
  });
});

describe("navigationRows (the help page's command rows)", () => {
  test("every verb appears once, grouped by where it goes, then the routes with an argument", () => {
    const rows = navigationRows();
    // A group row is verbs only (`/tasks /work …`); an argument row has more.
    const groups = rows.filter((row) => !row.keys.includes(",") && row.keys.split(" ").every((word) => /^\/[a-z]/u.test(word)));
    const verbs = groups.flatMap((row) => row.keys.split(" "));
    expect(verbs.sort()).toEqual(Object.keys(VERB_ROUTES).map((verb) => `/${verb}`).sort());
    const tasks = rows.find((row) => row.action === "Tasks (^T)");
    expect(tasks?.keys).toContain("/workflows");
    for (const words of ["resume that session", "a new session (^N)", "undo the last turn"]) {
      expect(rows.some((row) => row.action === words)).toBe(true);
    }
    expect(rows.some((row) => row.keys.startsWith("/sessions resume <id>"))).toBe(true);
  });
});
