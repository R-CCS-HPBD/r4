/**
 * Lane UX-S6c: the sinks shell2 supplies to the frozen dispatcher (UI-D1).
 * The classic `actions` that would write a transcript row or open a pane
 * are pointed at shell2; nothing else is touched.
 */
import { describe, expect, test } from "bun:test";

import { BTW_FOLDED, OutputCollector, type Route, type Shown, classicSinks, installSinks } from "../../src/shell2/commands";
import { BTW_TITLE, CLASSIC_LIST_KINDS, askSideQuestion } from "../../src/shell2/commands/sinks";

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

  test("never replaces the classic chat entry (its pickers call the dispatcher back)", () => {
    expect(Object.keys(classicSinks(host().sinks))).not.toContain("dispatchSlashFromChat");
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

  test("follow-ups are sent as messages, a draft goes to the composer, /btw offline says why", () => {
    const h = host();
    const sinks = classicSinks(h.sinks);
    (sinks.sendFollowUps as (texts: unknown) => void)(["edit fit.py", " ", 3]);
    (sinks.setPendingChatDraft as (text: string) => void)("/teamup run ");
    (sinks.askBtw as (q: string) => void)("why?");
    (sinks.notify as (s: string, t: string, m: string) => void)("info", "Research goal", "use the Library");
    expect(h.log).toEqual(["submit:edit fit.py", "submit:3", "draft:/teamup run ", `toast:${BTW_FOLDED}`, "toast:Research goal: use the Library"]);
  });
});

describe("plan 2026-12-04: connect, sources and the list overlays (CN1, CN4, J3, S14), /btw (S10)", () => {
  test("the list kinds with no shell2 page open the classic overlay, with the target passed on", () => {
    const h = host();
    const opened: Array<[string, unknown]> = [];
    const original = (kind: never, target?: never) => opened.push([kind, target]);
    const sinks = classicSinks(h.sinks, { openListOverlay: original });
    for (const kind of ["connect", "sources", "changes", "governance", "skills", "mcp"]) (sinks.openListOverlay as (k: string) => void)(kind);
    (sinks.openListOverlay as (k: string, t: string) => void)("jobgraph", "fx-job-1");
    (sinks.openListOverlay as (k: string) => void)("workflow");
    expect(opened).toEqual([
      ["connect", null],
      ["sources", null],
      ["changes", null],
      ["governance", null],
      ["skills", null],
      ["mcp", null],
      ["jobgraph", "fx-job-1"],
    ]);
    expect([...CLASSIC_LIST_KINDS].sort()).toEqual(["changes", "connect", "governance", "jobgraph", "mcp", "skills", "sources"]);
    // `workflow` keeps its shell2 page.
    expect(h.routes).toEqual([{ kind: "page", page: "library" }]);
  });

  test("/btw asks session.side_question and shows the answer on the output page, never as a turn", async () => {
    const h = host();
    const asked: Array<[string, unknown]> = [];
    const bridge = {
      request: async (method: string, params?: unknown) => {
        asked.push([method, params]);
        return { question: "q", answer: "4" };
      },
    };
    const sinks = classicSinks(h.sinks, { bridge: () => bridge });
    await (sinks.askBtw as (q: string) => Promise<void>)("what is 2+2");
    expect(asked).toEqual([["session.side_question", { question: "what is 2+2" }]]);
    expect(h.shown).toEqual([{ kind: "page", title: BTW_TITLE, lines: ["Q: what is 2+2", "4"] }]);
    expect(h.log.filter((line) => line.startsWith("submit:"))).toEqual([]);
  });

  test("/btw: a failed side question says so on the page", async () => {
    const h = host();
    await askSideQuestion(h.sinks, { request: async () => Promise.reject(new Error("unknown method")) }, "why");
    expect(h.shown).toEqual([{ kind: "page", title: BTW_TITLE, lines: ["Q: why", "✗ side question failed: unknown method"] }]);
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
