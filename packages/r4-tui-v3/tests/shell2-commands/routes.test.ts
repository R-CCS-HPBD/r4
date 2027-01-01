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
import { NO_AMBIENT, TAB_CLOSE_OTHER, TAB_TOAST, canonicalCommand, canonicalLine } from "../../src/shell2/commands/routes";

/** The navigation verbs UI-D2 names (`/knowledge` left the list: S19). */
const PLAN_VERBS = ["overview", "research", "tasks", "work", "workflows", "infra", "settings", "loop", "logs", "catalog", "codeview", "sessions"];

describe("resolveRoute", () => {
  test("every navigation verb of the plan resolves to a route", () => {
    for (const verb of PLAN_VERBS) expect(resolveRoute(`/${verb}`)).not.toBeNull();
  });

  test("Tasks: /tasks /work /team /loop", () => {
    for (const line of ["/tasks", "/work", "/team", "/loop"]) {
      expect(resolveRoute(line)).toEqual({ kind: "tasks" });
    }
  });

  // 2026-12-30: `/workflow` opened Tasks (the frozen code's Work pane) and
  // `/workflow list` printed every workflow; the list was only in the
  // Library, under `/skills` and `/mcp`.
  test("the workflows have a page of their own: /workflow, /workflows, /workflow list", () => {
    for (const line of ["/workflow", "/workflows", "/workflow list", "/Workflow  ls "]) {
      expect(resolveRoute(line)).toEqual({ kind: "page", page: "workflows" });
    }
    expect(LIST_ROUTES.workflow).toEqual({ kind: "page", page: "workflows" });
    expect(LIST_ROUTES.skills).toEqual({ kind: "page", page: "library" });
    expect(LIST_ROUTES.mcp).toEqual({ kind: "page", page: "library" });
    // The other verbs stay the frozen command's.
    for (const line of ["/workflow list --all", "/workflow status run-1", "/workflow on"]) expect(resolveRoute(line)).toBeNull();
  });

  // 2026-12-24 (A13): `/bg` opened Tasks, where a `!cmd` never was.
  test("A13: /bg lists this console's background work", () => {
    expect(resolveRoute("/bg")).toEqual({ kind: "local", command: "bg" });
    expect(resolveRoute("/bg stop 2")).toEqual({ kind: "local", command: "bg" });
  });

  test("wave-4 join: /workflow graph <id> is the run's DAG viewer (lane UX-S6b)", () => {
    expect(resolveRoute("/workflow graph run-7")).toEqual({ kind: "graph", id: "run-7" });
    expect(resolveRoute("/Workflow  graph  run-7 ")).toEqual({ kind: "graph", id: "run-7" });
    // 2026-12-24 (A27): more than an id was the frozen dispatcher's, which
    // opens a classic overlay shell2 does not mount: the first token is the run.
    expect(resolveRoute("/workflow graph run-7 --x")).toEqual({ kind: "graph", id: "run-7" });
  });

  test("2026-12-24 (lane runs): /workflow show <name[@version]> is that workflow's definition page", () => {
    expect(resolveRoute("/workflow show fit-residuals@1.2.0")).toEqual({ kind: "page", page: "workflows", target: "fit-residuals@1.2.0" });
    expect(resolveRoute("/workflow describe fit-residuals")).toEqual({ kind: "page", page: "workflows", target: "fit-residuals" });
    expect(resolveRoute("/workflow info fit-residuals  ")).toEqual({ kind: "page", page: "workflows", target: "fit-residuals" });
    // Without a name, or with more than one word, the line is the dispatcher's as before.
    expect(resolveRoute("/workflow show")).toBeNull();
    expect(resolveRoute("/workflow show a b")).toBeNull();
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

  test("pages: /settings, /catalog (the science catalog), /infra (Compute), /overview and /status, /logs", () => {
    expect(resolveRoute("/settings")).toEqual({ kind: "page", page: "settings" });
    // Lane knowledge, 2026-12-24 (audit slash A28): its own page; words search the server.
    expect(resolveRoute("/catalog")).toEqual({ kind: "page", page: "catalog" });
    expect(resolveRoute("/catalog water model")).toEqual({ kind: "page", page: "catalog", target: "water model" });
    expect(resolveRoute("/infra")).toEqual({ kind: "page", page: "compute" });
    expect(resolveRoute("/overview")).toEqual({ kind: "page", page: "status" });
    expect(resolveRoute("/status")).toEqual({ kind: "page", page: "status" });
    expect(resolveRoute("/logs")).toEqual({ kind: "page", page: "log" });
  });

  test("a bare /knowledge (and /kb) is the Knowledge page; its verbs stay the frozen command's", () => {
    // Lane knowledge, 2026-12-24 (audit slash A28): S19 gave the bare verb
    // back to the frozen card because the Library had no project knowledge;
    // the Knowledge page has it (artifacts, graphs, the proposal inbox).
    expect(resolveRoute("/knowledge")).toEqual({ kind: "page", page: "knowledge" });
    expect(resolveRoute("/kb")).toEqual({ kind: "page", page: "knowledge" });
    expect(resolveRoute("/knowledge status")).toBeNull();
    expect(resolveRoute("/knowledge detail")).toBeNull();
    expect(resolveRoute("/library")).toEqual({ kind: "page", page: "library" });
  });

  test("S5: a bare /endpoint or /endpoints is Compute; with arguments a command", () => {
    expect(resolveRoute("/endpoint")).toEqual({ kind: "page", page: "compute" });
    expect(resolveRoute("/endpoints")).toEqual({ kind: "page", page: "compute" });
    expect(resolveRoute("/endpoint list")).toBeNull();
  });

  // 2026-12-24 (parity wave, lane pages, slash A18): every `/health …` but
  // `authz` is the status page; the frozen report reads a workspace the
  // next shell never fills. It was: `/health <args>` is the frozen command.
  test("CN6: /health with or without arguments is the status page; /health authz is the frozen command", () => {
    expect(resolveRoute("/health")).toEqual({ kind: "page", page: "status" });
    expect(resolveRoute("/health --json")).toEqual({ kind: "page", page: "status" });
    expect(resolveRoute("/health authz")).toBeNull();
  });

  test("/research and the Research pane open the Research page (teams RES-1, 2026-12-25; it was a toast)", () => {
    expect(resolveRoute("/research")).toEqual({ kind: "page", page: "research" });
    expect(PANE_ROUTES.research).toEqual({ kind: "page", page: "research" });
  });

  test("/changes, /codeview, /codereview and /git open the Changes page (lane knowledge, audit slash A3, 2026-12-24)", () => {
    for (const line of ["/changes", "/codeview", "/codereview", "/git"]) expect(resolveRoute(line)).toEqual({ kind: "page", page: "changes" });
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

  test("S12: /tab is Sessions, /tab new and /new a new session", () => {
    expect(resolveRoute("/tab")).toEqual({ kind: "sessions" });
    expect(resolveRoute("/tab list")).toEqual({ kind: "sessions" });
    expect(resolveRoute("/tab new")).toEqual({ kind: "new-session" });
    expect(resolveRoute("/new")).toEqual({ kind: "new-session" });
  });

  // 2026-12-24 (A5, keys C17): every one of these was the same toast.
  test("A5: the tab verbs are moves between sessions", () => {
    expect(resolveRoute("/tab next")).toEqual({ kind: "tab", verb: "next" });
    expect(resolveRoute("/tab prev")).toEqual({ kind: "tab", verb: "prev" });
    expect(resolveRoute("/tab 2")).toEqual({ kind: "tab", verb: "jump", index: 2 });
    expect(resolveRoute("/tab close")).toEqual({ kind: "tab", verb: "close" });
    expect(resolveRoute("/tab reopen")).toEqual({ kind: "tab", verb: "reopen" });
    expect(resolveRoute("/tab close 3")).toEqual({ kind: "toast", text: TAB_CLOSE_OTHER });
    expect(resolveRoute("/tab 0")).toEqual({ kind: "toast", text: TAB_TOAST });
    expect(resolveRoute("/tab sideways")).toEqual({ kind: "toast", text: TAB_TOAST });
  });

  // 2026-12-24 (A24, TEAM-11): the frozen code answers these into the
  // classic Work pane's team section, which shell2 does not draw.
  // 2026-12-25 (teams LOOP-1, LOOP-3): the loop's viewer, not an output page.
  test("LOOP-3: /loops detail|status <id> and /loop status <id> open that loop's viewer", () => {
    expect(resolveRoute("/loops detail fx-loop-1")).toEqual({ kind: "loop", id: "fx-loop-1" });
    expect(resolveRoute("/loops status fx-loop-1")).toEqual({ kind: "loop", id: "fx-loop-1" });
    expect(resolveRoute("/loop status fx-loop-1")).toEqual({ kind: "loop", id: "fx-loop-1" });
    // The list and the control verbs stay the frozen command's.
    expect(resolveRoute("/loops list")).toBeNull();
    expect(resolveRoute("/loops stop fx-loop-1")).toBeNull();
    expect(resolveRoute("/loops detail")).toBeNull();
  });

  test("A24: /teamup list prints the teams; /teamup status <id> is that team's Task", () => {
    expect(resolveRoute("/teamup list")).toEqual({ kind: "local", command: "teams" });
    expect(resolveRoute("/teamup status fx-team-1")).toEqual({ kind: "team", id: "fx-team-1" });
    expect(resolveRoute("/team status fx-team-1")).toEqual({ kind: "team", id: "fx-team-1" });
    // A bare status (the newest team) and every other verb stay the command.
    expect(resolveRoute("/teamup status")).toBeNull();
    expect(resolveRoute("/teamup run fix the fit")).toBeNull();
  });

  // 2026-12-24 (A20): the classic ambient cards have no place here; the
  // frozen command would flip a setting nothing reads.
  test("A20: /settings ambient says so; the other settings verbs stay commands", () => {
    expect(resolveRoute("/settings ambient")).toEqual({ kind: "toast", text: NO_AMBIENT });
    expect(resolveRoute("/settings ambient off")).toEqual({ kind: "toast", text: NO_AMBIENT });
    expect(resolveRoute("/settings matrix")).toBeNull();
  });

  // 2026-12-24 (A1): `/run list` opened the Run page with a workflow named "list".
  test("A1: /run list|show|create|update are the frozen run command, not a workflow name", () => {
    for (const line of ["/run list", "/run show r-1", "/run create --name x", "/run update r-1 --status done"]) {
      expect(resolveRoute(line)).toBeNull();
    }
    expect(resolveRoute("/run listing@1.0.0")).toEqual({ kind: "page", page: "run", target: "listing@1.0.0" });
  });

  // 2026-12-24 (A26): the text after the verb made these frozen commands,
  // which rewind the classic transcript shell2 does not show.
  test("A26: /undo <text> and /rewind <text> are the same routes as the bare verbs", () => {
    expect(resolveRoute("/undo the last one")).toEqual({ kind: "undo" });
    expect(resolveRoute("/rewind 2")).toEqual({ kind: "rewind" });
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
    for (const line of ["/loop stop L1", "/research stop", "/overview json", "/logs 50", "/workflow cancel run-1"]) {
      expect(resolveRoute(line)).toBeNull();
    }
  });

  test("a line that is not a navigation verb, or not a command, has no route", () => {
    expect(resolveRoute("/skills list")).toBeNull();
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
    // 2026-12-24 (slash.md E): no "not in this preview" on screen.
    expect(paneRoute(LIST_ROUTES, "nonsense")).toEqual({ kind: "toast", text: "this console has no nonsense pane: ? lists where things are" });
  });

  test("a page not mounted says which page", () => {
    expect(pageNotYet("compute")).toBe("Compute (/compute) did not open: type its command to try again");
    expect(pageNotYet("library")).toBe("the Library (/library) did not open: type its command to try again");
    for (const page of ["compute", "library", "settings", "status"] as const) expect(pageNotYet(page)).not.toContain("preview");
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
    expect(tasks?.keys).toContain("/work");
    expect(rows.find((row) => row.action === "the workflows (/workflows)")?.keys).toBe("/workflow /workflows");
    for (const words of ["resume that session", "a new session (^N)", "undo the last turn"]) {
      expect(rows.some((row) => row.action === words)).toBe(true);
    }
    expect(rows.some((row) => row.keys.startsWith("/sessions resume <id>"))).toBe(true);
  });
});
