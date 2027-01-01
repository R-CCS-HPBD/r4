/** The fixed rows, the dock and `renderLines` as a whole (plan section 2.2). */

import { describe, expect, test } from "bun:test";

import { displayWidth } from "../../src/lib/markdown-wrap";
import {
  type Row,
  type ThreadUi,
  STATE_GLYPHS,
  SPINNER_FRAMES,
  askCard,
  askOptions,
  composerRows,
  dockRows,
  headerRow,
  liveLine,
  makeCtx,
  markdownLines,
  pageFooterRow,
  queuedRows,
  renderLines,
  renderText,
  rowText,
} from "../../src/render";
import { type Ask, type SessionView, openAsks } from "../../src/view";
import { deepFreeze } from "../view/helpers";
import { GOLDEN, Log, T0, approval, background, failedTurn, finished, idleNew, limited, streaming } from "./fixtures";

const text = (rows: Row[]) => rows.map(rowText);
const header = (view: SessionView, width: number, ui: ThreadUi = {}) => rowText(headerRow(makeCtx(view, width, ui)));
const live = (view: SessionView, width: number, ui: ThreadUi = {}) => text(liveLine(makeCtx(view, width, ui)));
const footer = (view: SessionView, width: number, ui: ThreadUi = {}) => rowText(pageFooterRow(makeCtx(view, width, ui)));

describe("header", () => {
  test("project and title at the left, the attention summary at the right edge", () => {
    const { view, ui } = background();
    const row = header(view, 80, ui);
    expect(row).toStartWith(" example · fit residuals ");
    expect(row).toEndWith(" 4 running · 1 needs you");
    expect(displayWidth(row)).toBe(80);
    expect(header(idleNew().view, 80)).toMatch(/^ example · new session +idle$/);
    expect(header(failedTurn().view, 80)).toEndWith(" error");
  });

  test("the summary is never cut before the left side", () => {
    const { view, ui } = background();
    const row = header(view, 34, ui);
    expect(row).toEndWith(" 4 running · 1 needs you");
    expect(row).toContain("…");
    expect(displayWidth(row)).toBe(34);
  });

  test("the client's own counts win; two Asks read `need you`", () => {
    const { view } = finished();
    expect(header(view, 60, { attention: { running: 2, needsYou: 2 } })).toEndWith(" 2 running · 2 need you");
    expect(header(view, 60, { attention: { running: 0, needsYou: 1 } })).toEndWith(" 1 needs you");
  });

  test("inside a Task the left side is a breadcrumb", () => {
    const { view, ui } = background({ taskId: "job" });
    expect(header(view, 120, ui)).toStartWith(" example › fit residuals › teamup paper-review › experiment › job 468124 ");
  });
});

describe("live line", () => {
  test("label, turn clock, tokens, stop hint; nothing when no turn runs", () => {
    const { view, ui } = streaming();
    expect(live(view, 80, ui)).toEqual([" ⠋ read_file data/picks.csv · 7s · 1 tool · 4.1k tok · esc esc stop"]);
    expect(live(finished().view, 80)).toEqual([]);
  });

  test("under 60 columns the tokens go, then the label is cut; the clock and the stop hint stay", () => {
    const { view, ui } = streaming();
    expect(live(view, 59, ui)).toEqual([" ⠋ read_file data/picks.csv · 7s · esc esc stop"]);
    const narrow = live(view, 36, ui)[0] as string;
    expect(narrow).toEndWith("… · 7s · esc esc stop");
    expect(displayWidth(narrow)).toBeLessThanOrEqual(36);
  });

  test("children that outlive the turn change the stop hint; the count goes before the label", () => {
    const { view, ui } = background();
    expect(live(view, 80, ui)).toEqual([" ⠋ teamup paper-review · 2 running · 3m12s · esc esc stops this turn only"]);
    expect(live(view, 66, ui)).toEqual([" ⠋ teamup paper-review · 3m12s · esc esc stops this turn only"]);
    expect(live(view, 46, ui)).toEqual([" ⠋ teamup paper-review · 3m12s · esc esc stop"]);
    expect(live(view, 40, ui)).toEqual([" ⠋ teamup paper-… · 3m12s · esc esc stop"]);
  });

  test("an Ask that blocks the turn replaces the spinner row", () => {
    const { view, ui } = approval();
    expect(live(view, 80, ui)).toEqual([" ? waiting for you · shell_exec · 12s"]);
  });

  test("scrolled up: new rows are counted at the right", () => {
    const { view, ui } = streaming();
    const row = live(view, 80, { ...ui, newBelow: 3 })[0] as string;
    expect(row).toEndWith(" 3 new ↓");
    expect(displayWidth(row)).toBe(80);
  });

  test("a waiting Ask keeps new rows at the right", () => {
    const { view, ui } = approval();
    const row = live(view, 80, { ...ui, newBelow: 3 })[0] as string;
    expect(row).toContain("waiting for you");
    expect(row).toEndWith(" 3 new ↓");
    expect(displayWidth(row)).toBe(80);
  });

  test("a label never ends in a doubled ellipsis", () => {
    const view = new Log().turn(0, "t1", "go").add(0, "t1/a", "tool", { tool: { name: "shell_exec", primaryArg: "python fit.py --input data/picks.csv --more" } }).view();
    for (let width = 30; width < 70; width += 1) expect(live(view, width, { now: T0 + 1000 })[0]).not.toContain("……");
  });
});

describe("composer and page footer", () => {
  test("the placeholder is constant; typed text replaces it and grows to 8 rows", () => {
    const { view } = streaming();
    expect(text(composerRows(makeCtx(view, 80)))).toEqual([" › Message R4…"]);
    expect(text(composerRows(makeCtx(view, 80, { input: "also plot\nthe histogram" })))).toEqual([" › also plot", "   the histogram"]);
    const long = Array.from({ length: 12 }, (_, index) => `line ${index}`).join("\n");
    expect(composerRows(makeCtx(view, 80, { input: long }))).toHaveLength(8);
  });

  test("a read-only child says so in the composer row", () => {
    const { view, ui } = background({ taskId: "exp" });
    expect(text(composerRows(makeCtx(view, 80, ui)))).toEqual(["   read-only child · esc back"]);
    const steer = new Log().task(0, { id: "k", kind: "agent", title: "a", state: "running", steerable: true }).view();
    expect(text(composerRows(makeCtx(steer, 80, { taskId: "k" })))).toEqual([" › Message R4…"]);
  });

  test("model, mode and ctx at the left; keys and help at the right edge", () => {
    const row = footer(failedTurn().view, 80);
    expect(row).toMatch(/^ glm-5\.3 · chat · ctx 9% +\. retry · edit · details · \? help$/);
    expect(displayWidth(row)).toBe(80);
  });

  test("narrow: keys go first, then the model; the mode and an exception are never cut", () => {
    const { view, ui } = background();
    const withDown = { ...ui, exceptions: ["umrs down"] };
    expect(footer(view, 80, withDown)).toMatch(/^ glm-5\.3 · autopilot · ctx 22% +umrs down · enter open · \^T tasks · \? help$/);
    expect(footer(view, 60, withDown)).toMatch(/^ glm-5\.3 · autopilot · ctx 22% +umrs down · \? help$/);
    expect(footer(view, 42, withDown)).toMatch(/^ glm-5\.3 · autopilot · ctx 22% +umrs down$/);
    expect(footer(view, 32, withDown)).toMatch(/^ autopilot · ctx 22% +umrs down$/);
    expect(footer(view, 24, withDown)).toMatch(/^ autopilot +umrs down$/);
  });

  test("a toast replaces the left half; limited detail is an exception", () => {
    expect(footer(finished().view, 80, { toast: "all folds open" })).toMatch(/^ all folds open · chat · ctx 18% +\^O detail · \^T tasks · \? help$/);
    // The detail key is named only while a block has detail to open (QA 2026-12-14).
    expect(footer(idleNew().view, 80)).not.toContain("^O detail");
    expect(footer(limited().view, 80)).toContain("limited detail (remote) · ");
  });

  test("a long notice retains its warning prefix and an untruncated mode chip", () => {
    const toast = "autopilot: tools run without asking · deleting your files still asks · shift+tab changes mode";
    const { view } = background();
    const wide = footer(view, 120, { toast });
    expect(wide).toContain(toast);
    expect(wide).toMatch(/ · autopilot(?: · ctx 22%)? /u);
    const narrow = footer(view, 80, { toast });
    expect(narrow).toStartWith(" autopilot: tools run");
    expect(narrow).toMatch(/ · autopilot(?: · ctx 22%)? /u);
    const failure = footer(finished().view, 32, { toast: "mode unchanged — switch failed: owner refused" });
    expect(failure).toContain("chat");
    expect(failure).toContain("mode unchanged");
  });
});

describe("dock", () => {
  const ask = (view: SessionView): Ask => openAsks(view)[0] as Ask;

  test("the card: prompt, preview, reason, numbered options, the note hint", () => {
    const { view, ui } = approval();
    const rows = text(askCard(ask(view), makeCtx(view, 100, ui)));
    expect(rows[0]).toMatch(/^ ┌ Run this command\? ─+┐$/);
    const inner = (left: string, right = "") => ` │ ${left}${" ".repeat(94 - left.length - right.length)}${right} │`;
    expect(rows.slice(1, 6)).toEqual([
      inner("$ python fit.py --input data/picks.csv"),
      inner("cwd ~/proj/example · sandbox off · asked because: shell commands ask in chat"),
      inner("▸ 1 Yes, once"),
      inner("  2 Yes, always for shell_exec this session"),
      inner("  3 No, tell R4 what to do instead", "tab adds a note"),
    ]);
    expect(rows[6]).toBe(` └${"─".repeat(96)}┘`);
    expect(new Set(rows.map(displayWidth)).size).toBe(1);
  });

  test("the card is at most 100 columns wide and keeps the selection", () => {
    const { view, ui } = approval({ askSelected: 2 });
    const rows = text(askCard(ask(view), makeCtx(view, 180, ui)));
    expect(displayWidth(rows[0] as string)).toBe(101);
    expect(rows.filter((row) => row.includes("▸"))).toEqual([expect.stringContaining("▸ 3 No, tell R4")]);
    expect(askOptions(ask(view), 9).map((option) => option.selected)).toEqual([false, false, true]);
    expect(askOptions(ask(view)).map((option) => `${option.key}=${option.id}`)).toEqual(["1=once", "2=always", "3=no"]);
  });

  test("a narrow card wraps its options and the command; nothing is cut", () => {
    const { view, ui } = approval();
    const rows = text(askCard(ask(view), makeCtx(view, 40, ui)));
    const inner = rows.slice(1, -1).map((row) => row.slice(3, -2).trim()).join(" ");
    expect(inner.replace("↪ ", "").replace(/\s+/g, " ")).toContain("$ python fit.py --input data/picks .csv");
    expect(inner).toContain("2 Yes, always for shell_exec this session");
    expect(inner).not.toContain("…");
    for (const row of rows) expect(displayWidth(row)).toBeLessThanOrEqual(40);
  });

  test("a card taller than its room scrolls inside itself", () => {
    const preview = Array.from({ length: 30 }, (_, index) => `+ line ${index}`).join("\n");
    const view = new Log()
      .turn(0, "t1", "go")
      .op(0, "ask.open", { ask: { id: "a", kind: "approval", prompt: "Write the file?", preview, options: [{ id: "y", label: "Yes" }, { id: "n", label: "No" }], allowNote: false } })
      .view();
    const rows = text(askCard(ask(view), makeCtx(view, 80), 8));
    expect(rows).toHaveLength(8);
    expect(rows[4]).toContain("… 27 more lines ↓");
    expect(rows.slice(5, 7).join("")).toContain("2 No");
    const middle = text(askCard(ask(view), makeCtx(view, 80), 8, 9));
    expect(middle[4]).toContain("… 9 lines above ↑ · 18 more lines ↓");
    const bottom = text(askCard(ask(view), makeCtx(view, 80), 8, 27));
    expect(bottom.join("\n")).toContain("+ line 29");
    expect(bottom.join("\n")).toContain("27 lines above ↑");
    expect(bottom.join("\n")).toContain("▸ 1 Yes");
  });

  test("typing: one row, no card, no focus taken", () => {
    const { view, ui } = approval({ input: "also" });
    expect(text(dockRows(makeCtx(view, 80, ui)))).toEqual([" ? approval waiting — ^G to answer"]);
  });

  test("a child's Ask shows its origin as one row, and as a card once opened", () => {
    const { view, ui } = background();
    expect(text(dockRows(makeCtx(view, 80, ui)))).toEqual([" ? from reviewer › write_file results/fit.md — ^G to answer"]);
    const card = text(dockRows(makeCtx(view, 80, { ...ui, answering: "a2" })));
    expect(card[0]).toStartWith(" ┌ from reviewer › write_file results/fit.md ─");
    const inside = text(dockRows(makeCtx(view, 80, { ...ui, taskId: "rev" })));
    expect(inside[0]).toStartWith(" ┌ write_file results/fit.md ─");
  });

  test("more open Asks are counted on the row", () => {
    const { view, ui } = approval({ input: "x" });
    const two = new Log()
      .turn(0, "t1", "go")
      .op(0, "ask.open", { ask: { id: "a", kind: "question", prompt: "A?", options: [], allowNote: true } })
      .op(10, "ask.open", { ask: { id: "b", kind: "plan", prompt: "B?", options: [], allowNote: true } })
      .view();
    expect(text(dockRows(makeCtx(two, 80, { input: "x" })))).toEqual([" ? question waiting — ^G to answer (+1 more)"]);
    expect(text(dockRows(makeCtx(view, 80, ui)))).toHaveLength(1);
  });

  test("queued messages: dim rows, at most three, the newest can be taken back", () => {
    const { view } = streaming();
    const one = text(queuedRows(makeCtx(view, 60, { queued: ["also plot the histogram"] })));
    expect(one).toEqual([`   › also plot the histogram${" ".repeat(11)}(queued · ↑ to edit)`]);
    const many = text(queuedRows(makeCtx(view, 60, { queued: ["a", "b", "c", "d", "e"] })));
    expect(many.map((row) => row.replace(/ {2,}/g, " | "))).toEqual([
      " | › c | (+2 more queued)",
      " | › d | (queued)",
      " | › e | (queued · ↑ to edit)",
    ]);
  });
});

describe("renderLines", () => {
  const all = Object.entries(GOLDEN);

  test("rows come in the order of the regions", () => {
    const { view, ui } = approval();
    const regions = renderLines(view, 80, ui).map((row) => row.region);
    const order: string[] = ["header", "thread", "live", "dock", "composer", "footer"];
    const ranks = regions.map((region) => order.indexOf(region));
    expect(ranks).toEqual([...ranks].sort((x, y) => x - y));
    expect(Array.from(new Set<string>(regions))).toEqual(order);
    expect(regions.filter((region) => region === "header" || region === "footer")).toHaveLength(2);
  });

  test("fixed chrome is 3 rows idle and 4 rows while a turn runs", () => {
    const chrome = (rows: Row[]) => rows.filter((row) => row.region !== "thread" && row.region !== "dock").length;
    expect(chrome(renderLines(finished().view, 80, finished().ui))).toBe(3);
    expect(chrome(renderLines(idleNew().view, 80, idleNew().ui))).toBe(3);
    expect(chrome(renderLines(streaming().view, 80, streaming().ui))).toBe(4);
  });

  test("pure: the same input gives the same rows and nothing is mutated", () => {
    for (const [, make] of all) {
      const { view, ui } = make();
      deepFreeze(view);
      deepFreeze(ui);
      expect(renderLines(view, 80, ui)).toEqual(renderLines(view, 80, ui));
    }
  });

  test("no row is wider than the screen, from 40 to 180 columns", () => {
    for (const [name, make] of all) {
      for (const width of [40, 48, 60, 72, 80, 100, 120, 180]) {
        const { view, ui } = make();
        for (const row of renderLines(view, width, ui)) {
          expect([name, width, rowText(row), displayWidth(rowText(row)) <= width]).toEqual([name, width, rowText(row), true]);
        }
      }
    }
  });

  test("prose and code use the full width (QA 2026-12-14: no 100-column cap)", () => {
    const { view, ui } = finished();
    const rows = text(renderLines(view, 180, ui));
    const prose = rows.find((row) => row.includes("The linear fit gives")) as string;
    expect(displayWidth(prose)).toBeLessThanOrEqual(180);
    // A paragraph longer than 100 columns stays on one row of a wide terminal.
    const long = Array.from({ length: 22 }, (_, i) => `word${i}`).join(" ");
    const wide = markdownLines(long, { prose: makeCtx(view, 180, ui).avail, full: 176 });
    expect(wide.map((row) => displayWidth(row.spans.map((one) => one.text).join("")))).toEqual([displayWidth(long)]);
    const code = rows.find((row) => row.includes("residuals = t -")) as string;
    expect(code).toEndWith("per-station report");
  });

  test("code is never clipped at any width", () => {
    const code = "residuals = t - (slope * x + icpt)  # one residual per pick, in seconds, kept for the histogram and the per-station report";
    for (const width of [40, 60, 80, 120, 180]) {
      const { view, ui } = finished();
      const rows = text(renderLines(view, width, ui));
      const from = rows.findIndex((row) => row.includes("│ residuals = t -"));
      const until = rows.findIndex((row, index) => index > from && !row.includes("↪"));
      const back = rows.slice(from, until).map((row) => row.replace(/^\s*│ (↪ )?/, "")).join("");
      expect(back).toBe(code);
    }
  });

  test("with a height the screen has exactly that many rows and the thread fills the gap", () => {
    const { view, ui } = streaming();
    const rows = renderLines(view, 80, { ...ui, height: 24 });
    expect(rows).toHaveLength(24);
    expect(rows[0]?.region).toBe("header");
    expect(rows[23]?.region).toBe("footer");
    expect(rowText(rows[21] as Row)).toContain("(queued · ↑ to edit)");
  });

  test("a thread longer than its room shows its tail", () => {
    const { view, ui } = finished({ detail: true });
    const rows = text(renderLines(view, 80, { ...ui, height: 12 }));
    expect(rows).toHaveLength(12);
    // 2026-12-24 (parity row G23): the open footer also says when the turn began.
    expect(rows[8]).toContain("in 21.4k tok · out 1.6k tok");
    expect(rows[9]).toContain("started 11:14:00");
  });

  test("a focused expanded tool stays visible when its body exceeds the viewport", () => {
    const body = Array.from({ length: 25 }, (_, index) => `line ${index + 1}`).join("\n");
    const view = new Log().turn(0, "t1", "go").add(0, "t1/long", "tool", { tool: { name: "read_file", primaryArg: "data/picks.csv" }, body }).view();
    const rows = text(renderLines(view, 80, { height: 12, now: T0, focus: "t1/long", expand: { "t1/long": 2 } }));
    expect(rows).toHaveLength(12);
    expect(rows[1]).toContain("▌");
    expect(rows[1]).toContain("read_file data/picks.csv");
    expect(rows[2]).toContain("line 1");
  });

  test("the dock is capped so the Thread keeps at least 12 rows at 80x24", () => {
    const preview = Array.from({ length: 40 }, (_, index) => `+ line ${index}`).join("\n");
    const view = new Log()
      .turn(0, "t1", "go")
      .add(0, "t1/w", "tool", { state: "waiting", tool: { name: "write_file", primaryArg: "a.md" }, ref: { askId: "a" } })
      .op(0, "ask.open", { ask: { id: "a", kind: "approval", blockId: "t1/w", prompt: "Write the file?", preview, options: [{ id: "y", label: "Yes" }, { id: "n", label: "No" }], allowNote: true } })
      .view();
    const rows = renderLines(view, 80, { now: T0 + 1000, height: 24, queued: ["one", "two"] });
    expect(rows).toHaveLength(24);
    expect(rows.filter((row) => row.region === "thread").length).toBeGreaterThanOrEqual(12);
    expect(text(rows).some((row) => row.includes("more lines"))).toBe(true);
    expect(text(rows).some((row) => row.includes("2 No"))).toBe(true);
  });

  test("the ASCII set and reduced motion leave no spinner on the screen", () => {
    const unicode = [...Object.values(STATE_GLYPHS).filter((glyph) => glyph !== "?"), ...SPINNER_FRAMES];
    for (const [, make] of all) {
      const { view, ui } = make();
      const ascii = renderText(view, 80, { ...ui, ascii: true, exceptions: [] });
      expect(unicode.filter((glyph) => ascii.includes(glyph))).toEqual([]);
      const still = renderText(view, 80, { ...ui, reducedMotion: true, spinnerFrame: 4 });
      expect(SPINNER_FRAMES.filter((glyph) => still.includes(glyph))).toEqual([]);
    }
    const { view, ui } = streaming();
    expect(renderText(view, 80, { ...ui, spinnerFrame: 2 })).toContain("⠹ read_file data/picks.csv");
  });

  test("without a clock the latest time in the view is used, so a snapshot renders the same twice", () => {
    const { view } = streaming();
    expect(renderText(view, 80)).toBe(renderText(view, 80));
    expect(renderText(view, 80)).toContain("⠋ read_file data/picks.csv · 4s · 1 tool · esc esc stop");
  });

  test("a remote session with limited detail shows text and tool blocks only, and says so", () => {
    const { view, ui } = limited();
    const out = renderText(view, 80, ui);
    expect(out).toContain("· limited detail (remote)");
    expect(out).not.toContain("thought");
    expect(out).not.toContain("context:");
  });

  test("the welcome is the thread of a session with no turn, and goes with the first message", () => {
    const { view, ui } = idleNew();
    expect(renderText(view, 80, ui)).toContain("R4 · glm-5.3 via rccs");
    const first = new Log({ title: "" }).turn(0, "t1", "hello").view();
    expect(renderText(first, 80, ui)).not.toContain("Recent in");
  });
});
