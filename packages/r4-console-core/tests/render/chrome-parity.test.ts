/**
 * The fixed rows after the next-shell parity wave (2026-12-24, lane chrome):
 * the exceptions' order and their `+N`, the context's tokens, who granted
 * the mode, the finished tools and the waiting tool of the live line, a
 * local `!cmd`, the idle `N new ↓`, a run's steps in the header, and the
 * shell prompt glyph. Each case fails on the rows of 2026-12-23.
 */

import { describe, expect, test } from "bun:test";

import { displayWidth } from "../../src/lib/markdown-wrap";
import { type ChromeUi, EXCEPTION_ORDER, exceptions, promptMark, runProgress } from "../../src/render/chrome";
import { type Row, composerRows, headerRow, liveLine, makeCtx, pageFooterRow, renderLines, rowText } from "../../src/render";
import type { SessionView } from "../../src/view";
import { Log, T0, approval, background, finished, idleNew, streaming } from "./fixtures";

const footerRow = (view: SessionView, width: number, ui: ChromeUi = {}): Row => pageFooterRow(makeCtx(view, width, ui));
const footer = (view: SessionView, width: number, ui: ChromeUi = {}): string => rowText(footerRow(view, width, ui));
const live = (view: SessionView, width: number, ui: ChromeUi = {}): string[] => liveLine(makeCtx(view, width, ui)).map(rowText);
const styleOf = (row: Row, text: string) => row.spans.find((part) => part.text === text)?.style;

const MANY = ["3 notices", "wt:fx-fit", "sandbox off", "armed: team fx-review", "umrs down", "lease 4m"];

describe("footer exceptions", () => {
  test("most severe first, whatever order the client gave", () => {
    const { view } = finished();
    expect(exceptions(makeCtx(view, 180, { exceptions: MANY }))).toEqual(["umrs down", "lease 4m", "sandbox off", "armed: team fx-review", "wt:fx-fit", "3 notices"]);
    expect(footer(view, 180, { exceptions: MANY })).toContain("umrs down · lease 4m · sandbox off · armed: team fx-review · wt:fx-fit · 3 notices · ");
  });

  test("a string no rule names is a failure, after the named failures and before the facts", () => {
    const { view } = finished();
    const row = footerRow(view, 180, { exceptions: ["wt:fx-fit", "fx: something new", "hpc down"] });
    expect(rowText(row)).toContain("hpc down · fx: something new · wt:fx-fit");
    expect(styleOf(row, "fx: something new")).toBe("failed");
  });

  test("80 columns: the most severe one and +N, the keys stay", () => {
    const { view } = finished();
    const row = footer(view, 80, { exceptions: MANY });
    expect(row).toMatch(/^ glm-5\.3 · chat · ctx 18% +umrs down · \+5 · \^O detail · \^T tasks · \? help$/);
    expect(displayWidth(row)).toBe(80);
    // One exception has nothing to count.
    expect(footer(view, 80, { exceptions: ["umrs down"] })).not.toContain("+");
  });

  test("a failure is loud, a countdown asks, a fact is dim", () => {
    const { view } = finished();
    const row = footerRow(view, 180, { exceptions: MANY });
    expect(styleOf(row, "umrs down")).toBe("failed");
    expect(styleOf(row, "lease 4m")).toBe("needsYou");
    expect(styleOf(row, "wt:fx-fit")).toBe("dim");
    expect(styleOf(row, "3 notices")).toBe("dim");
  });

  test("every rule has one way to match and a style", () => {
    for (const rule of EXCEPTION_ORDER) expect([rule.starts, rule.ends].filter((part) => part !== undefined)).toHaveLength(1);
  });
});

describe("footer left", () => {
  test("the context's tokens follow its share while there is room", () => {
    const { view } = finished();
    expect(footer(view, 120, { chrome: { ctxTokens: 12_345 } })).toStartWith(" glm-5.3 · chat · ctx 18% · 12.3k ");
    expect(footer(view, 120, { chrome: { ctxTokens: 0 } })).toStartWith(" glm-5.3 · chat · ctx 18%  ");
  });

  test("the tokens go before a key or the model does", () => {
    const { view } = finished();
    const row = footer(view, 56, { chrome: { ctxTokens: 12_345 } });
    expect(row).toMatch(/^ glm-5\.3 · chat · ctx 18% +\^O detail · \^T tasks · \? help$/);
    expect(footer(view, 80, { toast: "detail off", chrome: { ctxTokens: 12_345 } })).not.toContain("12.3k");
  });

  test("the mode says who granted it", () => {
    const { view } = background();
    expect(footer(view, 120, { chrome: { modeNote: "(policy)" } })).toStartWith(" glm-5.3 · autopilot (policy) · ctx 22% ");
    expect(footer(view, 32, { chrome: { modeNote: "(policy)" }, exceptions: ["umrs down"] })).toMatch(/^ autopilot \(policy\) +umrs down$/);
    // The note goes before the mode is cut.
    expect(footer(view, 24, { chrome: { modeNote: "(policy)" }, exceptions: ["umrs down"] })).toMatch(/^ autopilot +umrs down$/);
  });
});

describe("live line", () => {
  test("the tools the turn has finished are counted", () => {
    const { view, ui } = streaming();
    expect(live(view, 80, ui)).toEqual([" ⠋ read_file data/picks.csv · 7s · 1 tool · 4.1k tok · esc esc stop"]);
  });

  test("narrow: the tokens go first, then the finished tools", () => {
    const { view, ui } = streaming();
    expect(live(view, 62, ui)).toEqual([" ⠋ read_file data/picks.csv · 7s · 1 tool · esc esc stop"]);
    expect(live(view, 50, ui)).toEqual([" ⠋ read_file data/picks.csv · 7s · esc esc stop"]);
  });

  test("the waiting row names the tool that asks, while it fits", () => {
    const { view, ui } = approval();
    expect(live(view, 80, ui)).toEqual([" ? waiting for you · shell_exec · 12s"]);
    expect(live(view, 30, ui)).toEqual([" ? waiting for you · 12s"]);
  });

  test("a local !cmd has the row, with or without a turn", () => {
    const shell = { command: "make test FX_TOKEN=***", startedAt: T0 };
    const idle = finished();
    expect(live(idle.view, 80, { now: T0 + 12_000, chrome: { shell } })).toEqual([" ⠋ ! make test FX_TOKEN=*** · 12s · ^C stop"]);
    const busy = streaming();
    expect(live(busy.view, 80, { ...busy.ui, now: T0 + 12_000, chrome: { shell } })).toEqual([" ⠋ ! make test FX_TOKEN=*** · 12s · ^C stop"]);
  });

  test("a long command is cut, the stop key never", () => {
    const shell = { command: `python fit.py ${"--station fx-a ".repeat(12)}`, startedAt: T0 };
    const [row] = live(finished().view, 50, { now: T0 + 3_000, chrome: { shell } });
    expect(row).toEndWith("… · 3s · ^C stop");
    expect(displayWidth(row as string)).toBeLessThanOrEqual(50);
  });

  test("a child Thread shows its own turn, not the session's shell", () => {
    const { view, ui } = background({ taskId: "exp" });
    expect(live(view, 80, { ...ui, chrome: { shell: { command: "ls", startedAt: T0 } } }).join("")).not.toContain("! ls");
  });

  // 2026-12-25 (audit AGENT-5): the sub-agents that run, without Tasks.
  const agents = (titles: readonly string[], active: "tool" | "agent" | "none"): SessionView => {
    const log = new Log().turn(0, "t1", "go");
    titles.forEach((title, n) => log.task(n * 1000, { id: `k${n}`, kind: "agent", title, state: "running", startedAt: T0 + n * 1000 }));
    if (active === "tool") log.add(3000, "t1/r", "tool", { state: "running", tool: { name: "read_file", primaryArg: "a.csv" } });
    if (active === "agent") log.add(3000, "t1/k", "task", { state: "running", ref: { taskId: "k0" } });
    if (active === "none") log.endTurn(4000, "t1", "done");
    return log.view();
  };
  const at = { now: T0 + 12_000 };

  test("sub-agents are named beside the running tool; narrow, their names go before the count", () => {
    const view = agents(["reading", "fitting"], "tool");
    expect(live(view, 80, at)).toEqual([" ⠋ read_file a.csv · 2 agents: reading, fitting · 12s · esc esc stop"]);
    expect(live(view, 62, at)).toEqual([" ⠋ read_file a.csv · 2 agents · 12s · esc esc stop"]);
    expect(live(view, 40, at)).toEqual([" ⠋ read_file a.csv · 12s · esc esc stop"]);
  });

  test("the agent the turn waits for is not named twice", () => {
    expect(live(agents(["reading"], "agent"), 100, at)).toEqual([" ⠋ reading · 12s · esc esc stops this turn only"]);
    expect(live(agents(["reading", "fitting"], "agent"), 100, at)).toEqual([" ⠋ 2 agents: reading, fitting · 12s · esc esc stops this turn only"]);
    expect(live(agents(["reading", "fitting"], "agent"), 40, at)).toEqual([" ⠋ 2 agents · 12s · esc esc stop"]);
  });

  test("no turn runs: the agents have the row while they run, and name the key to them", () => {
    expect(live(agents(["reading", "fitting"], "none"), 80, at)).toEqual([" ⠋ 2 agents: reading, fitting · 12s · ^T tasks"]);
    expect(live(agents(["reading", "fitting"], "none"), 34, at)).toEqual([" ⠋ 2 agents · 12s · ^T tasks"]);
    expect(live(agents([], "none"), 80, at)).toEqual([]);
    expect(live(agents(["reading"], "none"), 80, { ...at, ascii: true })).toEqual([" * 1 agent: reading · 12s · ^T tasks"]);
  });

  test("long titles are cut and more than three agents are +N; every width holds", () => {
    const view = agents(["check the fit residuals of every station", "b", "c", "d", "e"], "tool");
    expect(live(view, 180, at)[0]).toContain("5 agents: check the fit residuals…, b, c +2 · ");
    for (let width = 30; width <= 180; width += 1) expect(displayWidth(live(view, width, at)[0] as string)).toBeLessThanOrEqual(width);
  });

  test("an agent of a plan run, a finished agent and a child Thread are left out", () => {
    const view = new Log()
      .task(0, { id: "planagent:r1:fit", kind: "agent", title: "fit", state: "running", startedAt: T0 })
      .task(0, { id: "k9", kind: "agent", title: "over", state: "done", startedAt: T0 })
      .view();
    expect(live(view, 80, at)).toEqual([]);
    expect(live(agents(["reading"], "none"), 80, { ...at, taskId: "k0" })).toEqual([]);
  });

  test("the shell row is a fourth fixed row of the frame", () => {
    const { view, ui } = finished();
    const withShell: ChromeUi = { ...ui, height: 24, chrome: { shell: { command: "sleep 30", startedAt: T0 } } };
    const rows = renderLines(view, 80, withShell);
    expect(rows).toHaveLength(24);
    expect(rows.filter((row) => row.region === "live").map(rowText)).toEqual([expect.stringContaining("! sleep 30")]);
  });
});

describe("scrolled up with no turn running", () => {
  test("the footer says how many rows are below", () => {
    const { view, ui } = finished();
    expect(footer(view, 80, { ...ui, newBelow: 12, keys: ["end follow"] })).toMatch(/ 12 new ↓ · end follow · \? help$/);
    expect(footer(view, 80, { ...ui, newBelow: 0 })).not.toContain("new ↓");
  });

  test("while a turn runs the live line has it, the footer does not say it twice", () => {
    const { view, ui } = streaming();
    expect(live(view, 80, { ...ui, newBelow: 12 })[0]).toEndWith("12 new ↓");
    expect(footer(view, 80, { ...ui, newBelow: 12 })).not.toContain("new ↓");
  });
});

describe("header", () => {
  const run = (progress: unknown, extra: Record<string, unknown> = {}) =>
    new Log({ state: "working" }).task(0, { id: "fx-run", kind: "workflow", title: "fx-fit@1", state: "running", progress, startedAt: T0, ...extra }).view();

  test("the steps of the newest running workflow run follow the count", () => {
    const view = run({ n: 3, m: 7 });
    expect(runProgress(makeCtx(view, 80))).toBe("▶ 3/7");
    expect(rowText(headerRow(makeCtx(view, 80)))).toEndWith(" 1 running · ▶ 3/7");
    expect(rowText(headerRow(makeCtx(view, 80, { attention: { running: 2, needsYou: 1 } })))).toEndWith(" 2 running · ▶ 3/7 · 1 needs you");
  });

  test("the newest of two runs is the one shown", () => {
    const view = new Log()
      .task(0, { id: "old", kind: "workflow", title: "a", state: "running", progress: { n: 6, m: 7 }, startedAt: T0 })
      .task(10, { id: "new", kind: "workflow", title: "b", state: "running", progress: { n: 1, m: 4 }, startedAt: T0 + 10 })
      .view();
    expect(runProgress(makeCtx(view, 80))).toBe("▶ 1/4");
  });

  test("2026-12-25: a run parked at a gate shows though nothing runs, goes before a newer running one, and needs you", () => {
    const gate = { state: "waiting", activity: "waiting for approval at review" };
    const alone = run({ n: 3, m: 7 }, gate);
    expect(rowText(headerRow(makeCtx(alone, 80)))).toEndWith(" ? gate 3/7 · 1 needs you");
    const both = new Log()
      .task(0, { id: "parked", kind: "workflow", title: "a", ...gate, progress: { n: 3, m: 7 }, startedAt: T0 })
      .task(10, { id: "newer", kind: "workflow", title: "b", state: "running", progress: { n: 1, m: 4 }, startedAt: T0 + 10 })
      .view();
    expect(rowText(headerRow(makeCtx(both, 80)))).toEndWith(" 1 running · ? gate 3/7 · 1 needs you");
  });

  test("no steps, a finished run, or a team-up's iterations: nothing", () => {
    expect(runProgress(makeCtx(run(undefined), 80))).toBe("");
    // 2026-12-25: a run at a manual gate says so where the user looks.
    expect(runProgress(makeCtx(run({ n: 3, m: 7 }, { activity: "waiting for approval at review" }), 80))).toBe("? gate 3/7");
    expect(runProgress(makeCtx(run({ n: 0, m: 0 }), 80))).toBe("");
    expect(runProgress(makeCtx(run({ n: 7, m: 7 }, { state: "done" }), 80))).toBe("");
    expect(runProgress(makeCtx(background().view, 80))).toBe("");
    expect(rowText(headerRow(makeCtx(idleNew().view, 80)))).toEndWith(" idle");
  });
});

describe("composer", () => {
  test("a !command draft has the shell glyph", () => {
    const { view } = finished();
    expect(composerRows(makeCtx(view, 80, { input: "!ls -la" })).map(rowText)).toEqual([" $ !ls -la"]);
    expect(composerRows(makeCtx(view, 80, { input: "ls -la" })).map(rowText)).toEqual([" › ls -la"]);
    expect(promptMark("!make").style).toBe("running");
    expect(promptMark("make !").text).toBe(" › ");
  });
});
