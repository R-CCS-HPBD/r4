/**
 * Lane UX-S6c: the sinks shell2 supplies to the frozen dispatcher (UI-D1).
 * The classic `actions` that would write a transcript row or open a pane
 * are pointed at shell2; nothing else is touched.
 */
import { describe, expect, test } from "bun:test";

import { OutputCollector, type Route, type Shown, classicSinks, installSinks } from "../../src/shell2/commands";
import { CLASSIC_LIST_KINDS, JOB_GRAPH_PREFIX, installQuiet, quietPollers } from "../../src/shell2/commands/sinks";

function host() {
  const shown: Shown[] = [];
  const log: string[] = [];
  const routes: Route[] = [];
  return {
    shown,
    log,
    routes,
    sinks: {
      output: new OutputCollector((one) => shown.push(one)),
      route: (route: Route) => routes.push(route),
      toast: (text: string) => log.push(`toast:${text}`),
      submit: (text: string) => log.push(`submit:${text}`),
      setDraft: (text: string) => log.push(`draft:${text}`),
    },
  };
}

describe("installSinks", () => {
  test("replaces only the named methods and undoes it", () => {
    const original = () => "classic";
    const other = () => "kept";
    const target: Record<string, unknown> = { sendSystemNotice: original, setProject: other };
    const restore = installSinks(target, { sendSystemNotice: () => "sink" });
    expect((target.sendSystemNotice as () => string)()).toBe("sink");
    expect(target.setProject).toBe(other);
    restore();
    expect(target.sendSystemNotice).toBe(original);
  });

  // 2026-12-24 (audit slash.md A33): reversed. The palette and the pickers
  // call `actions.dispatchSlashFromChat`; left classic, a row they ran
  // skipped shell2's routes and its output page. `entry-points.test.ts`
  // runs the table with the real frozen code.
  test("A33: the classic chat entry is shell2's port when the host has one", async () => {
    const h = host();
    const lines: string[] = [];
    const sinks = classicSinks({ ...h.sinks, dispatch: async (line: string) => void lines.push(line) });
    await (sinks.dispatchSlashFromChat as (line: string) => Promise<unknown>)("/tasks");
    expect(lines).toEqual(["/tasks"]);
  });

  test("A33: with no port the chat entry is the one the store had (a stand-in host)", async () => {
    const h = host();
    const lines: string[] = [];
    const sinks = classicSinks(h.sinks, { dispatchSlash: async (line: string) => void lines.push(`classic:${line}`) });
    await (sinks.dispatchSlashFromChat as (line: string) => Promise<unknown>)("/tasks");
    expect(lines).toEqual(["classic:/tasks"]);
  });
});

describe("classicSinks", () => {
  test("a notice is command output, not a transcript row", () => {
    const h = host();
    const sinks = classicSinks(h.sinks);
    (sinks.sendSystemNotice as (text: string) => void)("no background work");
    expect(h.shown).toEqual([{ kind: "toast", text: "no background work" }]);
  });

  test("a card and an error card are command output", () => {
    const h = host();
    const sinks = classicSinks(h.sinks);
    h.sinks.output.begin("/knowledge");
    (sinks.sendMgmtCard as (type: string, payload: unknown) => void)("loop-status", { loop_id: "L1", state: "running" });
    (sinks.sendErrorCard as (card: unknown) => void)({ what: "gateway down" });
    h.sinks.output.end();
    expect(h.shown).toHaveLength(1);
    const page = h.shown[0] as { kind: string; lines: string[] };
    expect(page.kind).toBe("page");
    expect(page.lines[0]).toBe("research loop");
    expect(page.lines).toContain("✗ gateway down");
  });

  test("a pane is a route: work is Tasks, infrastructure is Compute, a list overlay is the Library", () => {
    const h = host();
    const sinks = classicSinks(h.sinks);
    (sinks.openPane as (view: string) => void)("work");
    (sinks.openPane as (view: string) => void)("infrastructure");
    (sinks.openListOverlay as (kind: string) => void)("skills");
    (sinks.toggleHelp as () => void)();
    (sinks.requestQuit as () => void)();
    expect(h.routes).toEqual([
      { kind: "tasks" },
      { kind: "page", page: "compute" },
      { kind: "page", page: "library" },
      { kind: "help" },
      { kind: "quit" },
    ]);
  });

  test("follow-ups are sent as messages, a draft goes to the composer", () => {
    const h = host();
    const sinks = classicSinks(h.sinks);
    (sinks.sendFollowUps as (texts: unknown) => void)(["edit fit.py", " ", 3]);
    (sinks.setPendingChatDraft as (text: string) => void)("/teamup run ");
    (sinks.notify as (s: string, t: string, m: string) => void)("info", "Research goal", "use the Library");
    expect(h.log).toEqual(["submit:edit fit.py", "submit:3", "draft:/teamup run ", "toast:Research goal: use the Library"]);
  });
});

describe("plan 2026-12-04: connect, sources and the list overlays (CN1, CN4, J3, S14), /btw (S10)", () => {
  test("the list kinds with no shell2 page open the classic overlay, with the target passed on", () => {
    const h = host();
    const opened: Array<[string, unknown]> = [];
    const original = (kind: never, target?: never) => opened.push([kind, target]);
    const sinks = classicSinks(h.sinks, { openListOverlay: original });
    for (const kind of ["connect", "sources", "governance"]) (sinks.openListOverlay as (k: string) => void)(kind);
    (sinks.openListOverlay as (k: string, t: string) => void)("jobgraph", "fx-job-1");
    (sinks.openListOverlay as (k: string) => void)("workflow");
    expect(opened).toEqual([
      ["connect", null],
      ["sources", null],
      ["governance", null],
    ]);
    expect([...CLASSIC_LIST_KINDS].sort()).toEqual(["connect", "governance", "sources"]);
    // 2026-12-24 (lane runs): `/job <id>` is the job viewer (the route `graph`
    // of `job:<id>`), no longer the classic attempt timeline overlay.
    // `workflow` keeps its shell2 page.
    expect(h.routes).toEqual([{ kind: "graph", id: `${JOB_GRAPH_PREFIX}fx-job-1` }, { kind: "page", page: "workflows" }]);
    // A job overlay asked for with no id has no job to show: the Compute page, as before the overlay was mounted.
    (sinks.openListOverlay as (k: string) => void)("jobgraph");
    expect(h.routes.at(-1)).toEqual({ kind: "page", page: "compute" });
    // Lane knowledge, 2026-12-24: session changes, skills and MCP servers
    // have shell2 pages now (the Changes page; the Library's rows and their
    // actions), so their list overlays are routes, not the classic overlay.
    const before = h.routes.length;
    for (const kind of ["changes", "skills", "mcp"]) (sinks.openListOverlay as (k: string) => void)(kind);
    expect(opened).toHaveLength(3);
    expect(h.routes.slice(before)).toEqual([
      { kind: "page", page: "changes" },
      { kind: "page", page: "library" },
      { kind: "page", page: "library" },
    ]);
  });

  test("/btw and bare /btw go to the host's side questions; nothing is printed or sent as a turn", () => {
    const h = host();
    const asked: string[] = [];
    const sinks = classicSinks({ ...h.sinks, sideQuestion: (question: string) => void asked.push(question) });
    (sinks.askBtw as (q: string) => void)("what is 2+2");
    (sinks.askBtw as (q: string) => void)("");
    expect(asked).toEqual(["what is 2+2", ""]);
    expect([h.shown, h.log]).toEqual([[], []]);
  });

  test("/clear and /retry: the projection empties the Thread, so the classic transcript sinks do nothing", () => {
    const h = host();
    const sinks = classicSinks(h.sinks);
    (sinks.clearChat as () => void)();
    (sinks.dropTranscriptTurns as (ids: string[]) => void)(["t1"]);
    expect([h.shown, h.log, h.routes]).toEqual([[], [], []]);
  });

  test("a message a classic action sends (the web-access answer) is shell2's message", () => {
    const h = host();
    const sent: string[] = [];
    (classicSinks(h.sinks).sendChatMessage as (text: string) => void)("hello");
    (classicSinks(h.sinks, { sendMessage: (text) => sent.push(text) }).sendChatMessage as (text: string) => void)("held");
    (classicSinks(h.sinks).sendChatMessage as (text: string) => void)("  ");
    expect(h.log).toEqual(["submit:hello"]);
    expect(sent).toEqual(["held"]);
  });
});

// 2026-12-24 (audit slash.md E, teams D8, D9; A5, A6).
describe("the sinks of the parity wave", () => {
  test("D8: a keyed notice and its rows are one piece of command output", () => {
    const h = host();
    const sinks = classicSinks(h.sinks);
    h.sinks.output.begin("/plan status");
    (sinks.upsertSystemNotice as (key: string, text: string) => void)("plan:fx-run-1", "plan fx-run-1 · 1/3");
    (sinks.setNoticeDetails as (key: string, rows: string[]) => void)("plan:fx-run-1", ["step 1 done", "step 2 running"]);
    (sinks.upsertSystemNotice as (key: string, text: string) => void)("plan:fx-run-1", "plan fx-run-1 · 2/3");
    h.sinks.output.end();
    expect(h.shown).toEqual([{ kind: "page", title: "/plan status", lines: ["plan fx-run-1 · 2/3", "step 1 done", "step 2 running"] }]);
  });

  test("A6: an approval or a question of the frozen code is the dock's Ask; no classic card", () => {
    const h = host();
    const asks: string[] = [];
    const sinks = classicSinks({ ...h.sinks, openAsk: () => void asks.push("ask") });
    (sinks.openToolApproval as (card: unknown) => void)({ id: "fx-a-1" });
    (sinks.openAskUser as (card: unknown) => void)({ id: "fx-q-1", question: "which?" });
    expect(asks).toEqual(["ask", "ask"]);
  });

  test("A5: tabCreate and tabOpenSession are sessions of shell2", async () => {
    const h = host();
    const opened: string[] = [];
    const sinks = classicSinks({ ...h.sinks, openSession: (id: string) => void opened.push(id) });
    expect((sinks.tabCreate as (opts?: unknown) => unknown)()).toBeNull();
    (sinks.tabCreate as (opts?: unknown) => unknown)({ sessionId: "fx-s-2" });
    expect(await (sinks.tabOpenSession as (id: string) => Promise<boolean>)("fx-s-3")).toBe(true);
    expect(opened).toEqual(["", "fx-s-2", "fx-s-3"]);
  });

  test("an error notification carries the failed mark; an info one is as it is", () => {
    const h = host();
    const sinks = classicSinks(h.sinks);
    const notify = sinks.notify as (severity: string, title: string, message: string) => void;
    notify("error", "gateway", "down");
    notify("info", "settings", "saved");
    expect(h.log[0]).toMatch(/^toast:\S+ gateway: down$/u);
    expect(h.log[1]).toBe("toast:settings: saved");
  });

  // 2026-12-25: a warning left after a moment, as plain news does.
  test("a notification's own severity goes with its text", () => {
    const h = host();
    const said: unknown[][] = [];
    const sinks = classicSinks({ ...h.sinks, toast: (...args: unknown[]) => void said.push(args) });
    const notify = sinks.notify as (severity: string, title: string, message: string) => void;
    notify("warning", "budget", "80% used");
    notify("other", "gateway", "slow");
    expect(said).toEqual([["budget: 80% used", "warning"], ["gateway: slow"]]);
  });

  function pollers() {
    const calls: string[] = [];
    const loops = {
      list: async (opts?: { quiet?: boolean }) => void calls.push(`loops.list${opts?.quiet ? ":quiet" : ""}`),
      detail: async (id: string, opts?: { quiet?: boolean }) => void calls.push(`loops.detail:${id}${opts?.quiet ? ":quiet" : ""}`),
    };
    const teams = {
      _pollStatusQuiet: async () => void calls.push("teams.status"),
      _pollListQuiet: async () => void calls.push("teams.list"),
      list: async () => void calls.push("teams.list:asked"),
    };
    return { calls, loops, teams };
  }

  test("D9: the classic polls nothing draws make no request; a command's own read still does", async () => {
    const p = pollers();
    const undo = installQuiet({ loops: p.loops, teams: p.teams }, () => false);
    await p.loops.list({ quiet: true });
    await p.loops.detail("fx-loop-1", { quiet: true });
    await p.teams._pollStatusQuiet();
    await p.teams._pollListQuiet();
    expect(p.calls).toEqual([]);
    await p.loops.list({});
    await p.loops.detail("fx-loop-1", {});
    await p.teams.list();
    expect(p.calls).toEqual(["loops.list", "loops.detail:fx-loop-1", "teams.list:asked"]);
    undo();
    await p.teams._pollStatusQuiet();
    expect(p.calls.at(-1)).toBe("teams.status");
  });

  test("A9: the poll of a loop goes on while its notice is on the page on screen", async () => {
    const p = pollers();
    const sinks = quietPollers({ loops: p.loops, teams: p.teams }, (key) => key === "loop:fx-loop-1");
    await (sinks.loops.detail as (id: string, opts: { quiet: boolean }) => Promise<void>)("fx-loop-1", { quiet: true });
    await (sinks.loops.detail as (id: string, opts: { quiet: boolean }) => Promise<void>)("fx-loop-2", { quiet: true });
    expect(p.calls).toEqual(["loops.detail:fx-loop-1:quiet"]);
  });
});
