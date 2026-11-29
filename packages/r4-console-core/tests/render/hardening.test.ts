/** Limits of the renderer: the dock cap (plan section 2.2), display-safe
 * text for untrusted strings, and no row wider than the screen. */

import { describe, expect, test } from "bun:test";

import { displayWidth } from "../../src/lib/markdown-wrap";
import {
  type Row,
  type ThreadUi,
  CARD_MIN_ROWS,
  askCard,
  blockLines,
  dockRows,
  makeCtx,
  queuedRows,
  renderLines,
  rowText,
  safeData,
  safeText,
  turnRows,
} from "../../src/render";
import { type Ask, type Block, type SessionView, type Turn, blockById, openAsks, tableGet } from "../../src/view";
import { deepFreeze } from "../view/helpers";
import { Log, T0, approval, finished } from "./fixtures";

const text = (rows: Row[]) => rows.map(rowText);
const WIDTHS = [40, 60, 80, 120, 180];

function expectFits(rows: Row[], width: number): void {
  for (const row of rows) {
    expect([rowText(row), displayWidth(rowText(row)) <= width]).toEqual([rowText(row), true]);
  }
}

// ── dock cap ────────────────────────────────────────────────────────────────

const options = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ id: `o${index + 1}`, label: `option ${index + 1}` }));

function asking(ask: Record<string, unknown>): SessionView {
  return new Log()
    .turn(0, "t1", "go")
    .add(0, "t1/q", "ask", { state: "waiting", ref: { askId: "q" } })
    .op(0, "ask.open", { ask: { id: "q", allowNote: false, ...ask } })
    .view();
}

const threadCount = (rows: Row[]) => rows.filter((row) => row.region === "thread").length;
const dockCount = (rows: Row[]) => rows.filter((row) => row.region === "dock").length;

describe("dock cap", () => {
  test("many options scroll inside the card: the Thread keeps 12 rows at 80x24", () => {
    for (const count of [7, 9, 12, 20]) {
      const view = asking({ kind: "question", prompt: "Which one?", options: options(count) });
      const rows = renderLines(view, 80, { now: T0 + 1000, height: 24 });
      expect([count, rows.length]).toEqual([count, 24]);
      expect(threadCount(rows)).toBeGreaterThanOrEqual(12);
      expect(text(rows).some((row) => /… \d+ more\b/.test(row))).toBe(true);
      expect(text(rows).some((row) => row.includes("▸ 1 option 1"))).toBe(true);
    }
  });

  test("the window follows the selected option and counts what it hides", () => {
    const view = asking({ kind: "question", prompt: "Which one?", options: options(20) });
    const ask = openAsks(view)[0] as Ask;
    const rows = text(askCard(ask, makeCtx(view, 80, { askSelected: 15 }), 8));
    expect(rows).toHaveLength(8);
    expect(rows.slice(1, 7).map((row) => row.slice(3, -2).trim())).toEqual([
      "12 option 12",
      "13 option 13",
      "14 option 14",
      "15 option 15",
      "▸ 16 option 16",
      "… 15 more",
    ]);
    const last = text(askCard(ask, makeCtx(view, 80, { askSelected: 19 }), 8));
    expect(last[5]).toContain("▸ 20 option 20");
  });

  test("a long reason is cut and says so; the options and the preview stay", () => {
    const reason = `${"because ".repeat(125)}REASON-TAIL-64b1`;
    const view = asking({ kind: "plan", prompt: "Run this plan?", preview: "1. fit\n2. report", reason, options: options(2) });
    const rows = renderLines(view, 80, { now: T0 + 1000, height: 24 });
    expect(rows).toHaveLength(24);
    expect(threadCount(rows)).toBeGreaterThanOrEqual(12);
    const dock = text(rows.filter((row) => row.region === "dock"));
    expect(dock.some((row) => row.includes("1. fit"))).toBe(true);
    expect(dock.some((row) => /… \d+ more lines/.test(row))).toBe(true);
    expect(dock.some((row) => row.includes("▸ 1 option 1"))).toBe(true);
    expect(dock.some((row) => row.includes("2 option 2"))).toBe(true);
    const ask = openAsks(view)[0] as Ask;
    const bottom = text(askCard(ask, makeCtx(view, 80, { askSelected: 1 }), 8, 10_000)).join("\n");
    expect(bottom).toContain("REASON-TAIL-64b1");
    expect(bottom).toContain("lines above ↑");
    expect(bottom).toContain("▸ 2 option 2");
  });

  test("the one-row evidence viewport discloses content and both paging directions", () => {
    const preview = "PREVIEW-FIRST-a91c\nPREVIEW-SECOND-b82d";
    const view = asking({ kind: "approval", prompt: "Run?", preview, reason: "REASON-TAIL-c73e", options: options(2) });
    const ask = openAsks(view)[0] as Ask;
    const ctx = makeCtx(view, 80, { askSelected: 1 });
    const top = text(askCard(ask, ctx, 4));
    expect(top).toHaveLength(4);
    expect(top[1]).toContain("PREVIEW-FIRST-a91c");
    expect(top[1]).toContain("↓");
    expect(top[2]).toContain("▸ 2 option 2");
    const bottom = text(askCard(ask, ctx, 4, 10_000));
    expect(bottom[1]).toContain("REASON-TAIL-c73e");
    expect(bottom[1]).toContain("↑");
    expect(bottom[1]).not.toContain("↓");
    expect(bottom[2]).toContain("▸ 2 option 2");
    expectFits(askCard(ask, ctx, 4, 10_000), 80);
  });

  test("the compact disclosure markers never cut off the end of an evidence line", () => {
    const reason = `${"r".repeat(494)}REASON-EDGE-f73g`;
    const view = asking({ kind: "approval", prompt: "Run?", preview: "one\ntwo", reason, options: options(2) });
    const ask = openAsks(view)[0] as Ask;
    const rows = askCard(ask, makeCtx(view, 40, { askSelected: 1 }), 4, 10_000);
    expect(text(rows)[1]).toContain("REASON-EDGE-f73g");
    expect(text(rows)[1]).toContain("↑");
    expect(text(rows)[1]).not.toContain("↓");
    expectFits(rows, 40);
  });

  test("the card never has more rows than it is given, whatever it holds", () => {
    const preview = Array.from({ length: 30 }, (_, index) => `+ line ${index}`).join("\n");
    const view = asking({ kind: "approval", prompt: "Write?", preview, reason: "why ".repeat(200), options: options(20), allowNote: true });
    const ask = openAsks(view)[0] as Ask;
    for (const width of WIDTHS) {
      for (let room = CARD_MIN_ROWS; room <= 14; room += 1) {
        const rows = askCard(ask, makeCtx(view, width, { askSelected: 7 }), room);
        expect([width, room, rows.length <= room]).toEqual([width, room, true]);
        expect(text(rows).filter((row) => row.includes("▸ 8 option 8"))).toHaveLength(1);
        expectFits(rows, width);
      }
    }
  });

  test("with a height the screen has exactly that many rows, down to one", () => {
    for (let height = 1; height <= 30; height += 1) {
      const { view, ui } = approval({ queued: ["one", "two", "three", "four"] });
      const rows = renderLines(view, 80, { ...ui, height });
      expect([height, rows.length]).toEqual([height, height]);
    }
    const { view, ui } = approval();
    expect(rowText(renderLines(view, 80, { ...ui, height: 10 }).at(-1) as Row)).toContain("1-3 or ↑↓ enter");
  });

  test("a dock with no room for the card's frame shows the Ask as one row, then nothing", () => {
    const { view, ui } = approval();
    expect(text(dockRows(makeCtx(view, 80, ui), 2))).toEqual([" ? approval waiting — ^G to answer"]);
    expect(dockRows(makeCtx(view, 80, ui), 0)).toEqual([]);
  });

  test("queued rows give way to the Ask, and still count what is hidden", () => {
    const { view, ui } = approval({ queued: ["one", "two", "three"] });
    const rows = text(dockRows(makeCtx(view, 80, ui), 5));
    expect(rows).toHaveLength(5);
    expect(rows[0]).toMatch(/^ ┌ Run this command\?/);
    expect(rows[3]).toMatch(/› two\s+\(\+1 more queued\)/);
    expect(rows[4]).toMatch(/› three\s+\(queued · ↑ to edit\)/);
    expect(text(queuedRows(makeCtx(view, 80, ui), 0))).toEqual([]);
    expect(dockCount(renderLines(view, 80, { ...ui, height: 24 }))).toBeLessThanOrEqual(9);
  });
});

// ── display-safe text ───────────────────────────────────────────────────────

const HOSTILE = "ok\x1b]52;c;aGVsbG8=\x07 done\rOVER\ttab \x1b[31mred\x1b[0m \x9b2J\x7f\r\nend";
/** Any C0 control (tab and newline too), DEL, or C1. */
const CONTROL = /[\x00-\x1f\x7f-\x9f]/;

function hostileView(): SessionView {
  const h = HOSTILE;
  return new Log({ title: h, project: h, model: h, venue: h })
    .turn(0, "t1", h, { attachments: [h] })
    .done([100, 100], "t1/ctx", "context", { summary: h, body: h })
    .done([200, 300], "t1/think", "thinking", { body: h })
    .done([300, 400], "t1/text", "text", { body: `${h}\n\n\`\`\`sh\n${h}\n\`\`\`\n| a | b |\n|---|---|\n| ${"x\x1b[2Jy"} | 1 |` })
    .done([400, 500], "t1/tool", "tool", { tool: { name: `shell\x07exec`, primaryArg: "cat\x1b[2Jlog", resultSize: h }, body: h })
    .add(500, "t1/bad", "tool", { tool: { name: "python_exec", primaryArg: h }, body: h })
    .close(600, "t1/bad", "failed", { summary: h })
    .done([600, 700], "t1/plan", "plan", { summary: h, body: h })
    .done([700, 800], "t1/note", "notice", { summary: h, body: h })
    .done([800, 900], "t1/new", "hologram", { summary: h })
    .op(900, "artifact.add", { artifact: { id: "f1", kind: "figure", title: h, ref: "x" } })
    .done([900, 900], "t1/fig", "artifact", { ref: { artifactId: "f1" } })
    .task(900, { id: "k1", kind: "agent", title: h, state: "running", activity: h, startedAt: T0 + 900 })
    .add(900, "t1/task", "task", { ref: { taskId: "k1" }, summary: h })
    .task(900, { id: "run", kind: "teamup", title: h, state: "running", activity: h, startedAt: T0 + 900 })
    .task(900, { id: "child", parentId: "run", kind: "role", title: h, state: "waiting", activity: h, startedAt: T0 + 900 })
    .add(900, "t1/run", "task", { ref: { taskId: "run" } })
    .add(900, "t1/lost", "task", { ref: { taskId: "nowhere" }, summary: h })
    .done([950, 950], "t1/err", "error", { summary: h, error: { kind: "tool" }, body: h }, "failed")
    .add(1000, "t1/q", "ask", { state: "waiting", ref: { askId: "q" } })
    .op(1000, "ask.open", { ask: { id: "q", kind: "approval", blockId: "t1/q", prompt: h, preview: h, reason: h, options: [{ id: "a", label: h }, { id: "b", label: h }], allowNote: true } })
    .add(1100, "t1/live", "thinking", { body: h })
    .view();
}

const HOSTILE_UI: ThreadUi = {
  now: T0 + 5000,
  detail: true,
  queued: [HOSTILE, HOSTILE],
  toast: HOSTILE,
  exceptions: [HOSTILE],
  keys: [HOSTILE],
  recent: [{ title: HOSTILE, state: "done", detail: HOSTILE }],
};

function controlSpans(rows: readonly { spans: { text: string }[] }[]): string[] {
  return rows.flatMap((row) => row.spans.map((item) => item.text)).filter((item) => CONTROL.test(item));
}

describe("display-safe text", () => {
  test("safeText: SGR dropped, controls pictured, CR to newline, tab to blanks", () => {
    expect(safeText("plain text ✓")).toBe("plain text ✓");
    expect(safeText("a\x1b[1;31mred\x1b[0m")).toBe("ared");
    expect(safeText("x\x1b]52;c;aGk=\x07y")).toBe("x␛]52;c;aGk=␇y");
    expect(safeText("a\x1b[2Jb\x7f\x9b")).toBe("a␛[2Jb␡�");
    expect(safeText("a\tb")).toBe("a    b");
    expect(safeText("one\r\ntwo\rthree\n", true)).toBe("one\ntwo\nthree\n");
    expect(safeText("one\r\ntwo\rthree\n")).toBe("one two three");
  });

  test("no span of a hostile session holds a control character, at any width", () => {
    const view = hostileView();
    for (const width of WIDTHS) {
      for (const ui of [HOSTILE_UI, { ...HOSTILE_UI, input: HOSTILE }, { ...HOSTILE_UI, taskId: "k1" }, { ...HOSTILE_UI, height: 24 }]) {
        const rows = renderLines(view, width, ui);
        expect(controlSpans(rows)).toEqual([]);
        expectFits(rows, width);
      }
    }
    expect(controlSpans(renderLines(new Log({ title: "" }).view(), 80, HOSTILE_UI))).toEqual([]);
  });

  test("what was hidden is shown: the escape is a picture, the overwrite a new row", () => {
    const rows = text(renderLines(hostileView(), 120, HOSTILE_UI));
    expect(rows.some((row) => row.includes("✓ shell␇exec cat␛[2Jlog"))).toBe(true);
    expect(rows.some((row) => row.includes("│ ok␛]52;c;aGVsbG8=␇ done"))).toBe(true);
    expect(rows.some((row) => row.includes("│ OVER    tab red �2J␡"))).toBe(true);
    expect(rows.some((row) => row.includes("\x1b"))).toBe(false);
  });

  test("a builder that is handed a raw block, turn or Ask cleans it too", () => {
    const view = hostileView();
    const ctx = makeCtx(view, 80, HOSTILE_UI);
    const turn = tableGet(view.turns, "t1") as Turn;
    for (const item of turn.blocks) expect(controlSpans(blockLines(blockById(view, item.id) as Block, ctx))).toEqual([]);
    expect(controlSpans(turnRows(turn, ctx))).toEqual([]);
    expect(controlSpans(askCard(openAsks(view)[0] as Ask, ctx))).toEqual([]);
  });

  test("nothing is mutated; clean data is returned as it is", () => {
    const view = deepFreeze(hostileView());
    expect(tableGet(view.turns, "t1")?.user).toBe(HOSTILE);
    expect(renderLines(view, 80, HOSTILE_UI)).toEqual(renderLines(view, 80, HOSTILE_UI));
    const clean = finished().view;
    expect(safeData(clean)).toBe(clean);
    expect(makeCtx(clean, 80).view).toBe(clean);
  });

  test("an id is cleaned as a key and as a reference, and `__proto__` stays a row", () => {
    const view = new Log()
      .turn(0, "t1", "go")
      .task(0, { id: "k\x1b1", kind: "agent", title: "", state: "running", startedAt: T0 })
      .add(0, "t1/task", "task", { ref: { taskId: "k\x1b1" } })
      .task(0, { id: "__proto__", kind: "agent", title: "proto", state: "running", startedAt: T0 })
      .add(0, "t1/proto", "task", { ref: { taskId: "__proto__" } })
      .view();
    const safe = makeCtx(view, 80).view;
    expect(Object.keys(safe.tasks.byId)).toEqual(Object.keys(view.tasks.byId).map((key) => safeText(key)));
    expect(tableGet(safe.tasks, "k␛1")?.id).toBe("k␛1");
    expect(Object.getPrototypeOf(safe.tasks.byId)).toBe(Object.prototype);
    expect(controlSpans(renderLines(view, 80, { now: T0 + 1000 }))).toEqual([]);
  });
});

// ── width ───────────────────────────────────────────────────────────────────

describe("no row wider than the screen, with long fields", () => {
  const LONG = "wide ".repeat(60).trim();

  test("a task block whose Task has not arrived", () => {
    const view = new Log().turn(0, "t1", "go").add(0, "t1/lost", "task", { ref: { taskId: "nowhere" }, summary: LONG }).view();
    for (const width of WIDTHS) {
      const rows = renderLines(view, width, { now: T0 + 1000 });
      expectFits(rows, width);
      expect(text(rows).some((row) => /⤷ wide wide .*…$/.test(row))).toBe(true);
    }
  });

  test("a done tool with a long result size keeps its name; the size is cut", () => {
    const view = new Log().turn(0, "t1", "go").tool([0, 900], "t1/tool", "read_file", "data/picks.csv", LONG).view();
    for (const width of WIDTHS) {
      const rows = renderLines(view, width, { now: T0 + 1000 });
      expectFits(rows, width);
      expect(text(rows).some((row) => /✓ read_file data\/.* · wide .*…$/.test(row))).toBe(true);
    }
  });

  test("the options of an expanded ask block wrap under their number", () => {
    const view = asking({ kind: "question", prompt: "Which one?", options: [{ id: "a", label: LONG }, { id: "b", label: "short" }] });
    const answered = new Log()
      .turn(0, "t1", "go")
      .add(0, "t1/q", "ask", { state: "waiting", ref: { askId: "q" } })
      .op(0, "ask.open", { ask: { id: "q", kind: "question", prompt: "Which one?", allowNote: false, options: [{ id: "a", label: LONG }, { id: "b", label: "short" }] } })
      .op(500, "ask.resolve", { askId: "q", answer: "b" })
      .view();
    for (const width of WIDTHS) {
      expectFits(renderLines(view, width, { now: T0 + 1000, detail: true }), width);
      const rows = renderLines(answered, width, { now: T0 + 1000, detail: true });
      expectFits(rows, width);
      const words = text(rows).join(" ").split(/\s+/).filter((word) => word === "wide");
      expect(words.length).toBeGreaterThanOrEqual(60);
      expect(text(rows).some((row) => row.trim() === "2 short")).toBe(true);
    }
  });
});
