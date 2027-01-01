/**
 * The task row (plan section 2.6 row grammar): the cells, the text at any
 * width, what a cut never takes (elapsed time, needs-you marks), the ASCII
 * set, reduced motion, an unknown kind.
 */

import { describe, expect, test } from "bun:test";

import { displayWidth } from "../../src/lib/markdown-wrap";
import {
  ASCII_GLYPHS,
  GLYPHS,
  type TaskListOptions,
  type TaskRowParts,
  clockLabel,
  elapsedLabel,
  renderTaskLines,
  sectionRows,
  taskRow,
  taskRowParts,
  taskRowText,
  taskSections,
} from "../../src/tasks";
import { pickOne, rng } from "../view/helpers";
import { Log, MIN, NOW, SEC, T0, WAKE, fold, mouse, paperReview } from "./helpers";

const OPTIONS: TaskListOptions = { now: NOW, focusSid: "s1" };

function partsOf(log: Log, id: string, section?: string, extra: Partial<TaskListOptions> = {}): TaskRowParts {
  const options = { ...OPTIONS, focusSid: log.sid, ...extra };
  const rows = sectionRows(taskSections(fold(log), options));
  const ref = rows.find((row) => row.node?.task.id === id && (section === undefined || row.section === section));
  if (!ref) throw new Error(`no row ${id}`);
  return taskRowParts(ref, options);
}

function one(fields: Record<string, unknown>): Log {
  return new Log("s1").task({ id: "k", kind: "agent", title: "reviewer", state: "running", ...fields });
}

describe("elapsedLabel and clockLabel", () => {
  test("seconds, minutes and seconds, minutes, hours, days", () => {
    const labels = [0, 21 * SEC, 59_999, MIN, 192 * SEC, 9 * MIN + 59 * SEC, 10 * MIN, 59 * MIN, 60 * MIN, 125 * MIN, 24 * 60 * MIN, 80 * 60 * MIN];
    expect(labels.map(elapsedLabel)).toEqual(["0s", "21s", "59s", "1m00s", "3m12s", "9m59s", "10m", "59m", "1h", "2h05m", "1d", "3d"]);
  });

  test("a clock that ran backwards reads 0s", () => {
    expect(elapsedLabel(-5000)).toBe("0s");
  });

  test("hh:mm in UTC or at an offset, across midnight", () => {
    expect(clockLabel(WAKE)).toBe("02:00");
    expect(clockLabel(WAKE, 9 * 60)).toBe("11:00");
    expect(clockLabel(WAKE, -3 * 60)).toBe("23:00");
    expect(clockLabel(T0 + 23 * 60 * MIN + 59 * MIN, 1)).toBe("00:00");
  });
});

describe("taskRowParts", () => {
  test("glyph, title, state, what, elapsed for each kind of the plan screen", () => {
    const log = paperReview();
    const cell = (id: string) => {
      const parts = partsOf(log, id);
      return `${parts.glyph}|${parts.title}|${parts.state}|${parts.what}|${parts.elapsed}`;
    };
    expect(["teamup:paper-review", "role:experiment", "job:468124", "role:writer", "loop:tune-lr", "role:literature", "plan:s1"].map(cell)).toEqual([
      "▶|teamup paper-review|⠋|1/4|3m12s",
      "⤷|experiment|⠋|sbatch fit_array.sh · 6 tools|2m58s",
      "▣|job 468124|⠋|rccs ng-dgx-m3 · array 3/8|2m10s",
      "⤷|writer|◦|waiting|",
      "↻|loop tune-lr|◦|sleeping until 02:00, iteration 4|2h",
      "⤷|literature|✓|9 tools|1m40s",
      "☑|plan|✓|3/5 to-dos|",
    ]);
  });

  test("under Needs you the row is the question and its age", () => {
    expect(partsOf(paperReview(), "role:reviewer", "needs")).toMatchObject({
      glyph: "?",
      title: "reviewer",
      state: "",
      what: "write results/fit.md?",
      origin: "paper-review",
      elapsed: "21s",
      tone: "needs",
      needsYou: false,
    });
  });

  test("an ancestor carries the badge; several Asks are counted", () => {
    expect(partsOf(paperReview(), "teamup:paper-review").badge).toBe("?");
    const two = paperReview().ask("a2", NOW, "job:468124");
    expect(partsOf(two, "teamup:paper-review").badge).toBe("?2");
    expect(partsOf(two, "role:experiment")).toMatchObject({ badge: "?", needsYou: false });
    expect(partsOf(two, "loop:tune-lr").badge).toBe("");
  });

  test("a node that asks and is listed under Running says so itself", () => {
    const log = one({}).task({ id: "child", parentId: "k", kind: "job", title: "1", state: "running" }).ask("q", NOW, "k");
    expect(partsOf(log, "k", "running")).toMatchObject({ state: "?", tone: "needs", needsYou: true, badge: "" });
  });

  test("a step and an iteration lead with their state", () => {
    const log = new Log("s1").task({ id: "w", kind: "workflow", title: "w", state: "running" }).task({ id: "s", parentId: "w", kind: "step", title: "train", state: "running" });
    expect(partsOf(log, "s")).toMatchObject({ glyph: "⠋", state: "", title: "train" });
  });

  test("every state says itself in words where the glyph is shared", () => {
    const what = (fields: Record<string, unknown>) => partsOf(one(fields), "k").what;
    expect(what({ state: "queued" })).toBe("queued");
    expect(what({ state: "waiting" })).toBe("waiting");
    expect(what({ state: "waiting", activity: "waiting on experiment" })).toBe("waiting on experiment");
    expect(what({ state: "sleeping" })).toBe("sleeping");
    expect(what({ state: "sleeping", activity: "paused" })).toBe("sleeping, paused");
    expect(what({ state: "stopped" })).toBe("stopped");
    expect(what({ state: "stopped", activity: "timeout" })).toBe("stopped: timeout");
    expect(what({ state: "failed" })).toBe("failed");
    expect(what({ state: "failed", activity: "model timeout" })).toBe("failed: model timeout");
    expect(what({ state: "failed", activity: "failed: exit 2" })).toBe("failed: exit 2");
    expect(what({ state: "done", activity: "9 tools", progress: { n: 7, m: 7 } })).toBe("7/7 9 tools");
  });

  test("the wake time follows the client's offset", () => {
    const log = one({ state: "sleeping", wakeAt: WAKE });
    expect(partsOf(log, "k", undefined, { utcOffsetMin: 540 }).what).toBe("sleeping until 11:00");
  });

  test("a running clock ticks with now; an ended one is frozen; no start, no time", () => {
    const at = (now: number, fields: Record<string, unknown>) => partsOf(one(fields), "k", undefined, { now }).elapsed;
    expect([T0 + 5 * SEC, T0 + 65 * SEC].map((now) => at(now, { startedAt: T0 }))).toEqual(["5s", "1m05s"]);
    expect([T0 + 5 * SEC, T0 + 65 * SEC].map((now) => at(now, { state: "done", startedAt: T0, endedAt: T0 + 3 * SEC }))).toEqual(["3s", "3s"]);
    expect(at(NOW, {})).toBe("");
    expect(at(NOW, { state: "done", startedAt: T0 })).toBe("");
  });

  test("a folded node says how many nodes it hides", () => {
    const log = one({ state: "done", activity: "ok", endedAt: T0 })
      .task({ id: "c1", parentId: "k", kind: "job", title: "1", state: "done", endedAt: T0 })
      .task({ id: "c2", parentId: "c1", kind: "job", title: "2", state: "done", endedAt: T0 });
    expect(partsOf(log, "k").what).toBe("ok (+2)");
  });

  test("a kind this client does not know is a dim row that still shows its state", () => {
    const log = new Log("s1").task({ id: "x", kind: "portal", title: "gate", state: "running" }).task({ id: "partial" });
    expect(partsOf(log, "x")).toMatchObject({ dim: true, glyph: "·", state: "⠋", title: "gate" });
    expect(partsOf(log, "partial")).toMatchObject({ dim: true, glyph: "·", state: "◦", title: "partial", what: "queued" });
    expect(partsOf(paperReview(), "plan:s1").dim).toBe(false);
  });

  test("a kind word already in the title is not doubled; a multi-line title is one line", () => {
    const log = new Log("s1").task({ id: "j", kind: "job", title: "job 468124", state: "running" }).task({ id: "l", kind: "loop", title: "tune\n  the lr", state: "running" });
    expect(partsOf(log, "j").title).toBe("job 468124");
    expect(partsOf(log, "l")).toMatchObject({ title: "loop tune the lr", shortTitle: "loop tune the lr" });
    expect(partsOf(paperReview(), "teamup:paper-review").shortTitle).toBe("paper-review");
  });
});

describe("glyph options", () => {
  test("the spinner frame is the caller's; reduced motion is static", () => {
    const glyph = (extra: Partial<TaskListOptions>) => partsOf(one({}), "k", undefined, extra).state;
    expect([0, 1, 9, 10, 11].map((spinnerFrame) => glyph({ spinnerFrame }))).toEqual(["⠋", "⠙", "⠏", "⠋", "⠙"]);
    expect(glyph({ reducedMotion: true, spinnerFrame: 4 })).toBe("●");
    expect(glyph({ ascii: true, reducedMotion: true, spinnerFrame: 4 })).toBe("*");
  });

  test("the ASCII set has one ASCII glyph for every glyph of the default set", () => {
    expect(Object.keys(ASCII_GLYPHS.tone)).toEqual(Object.keys(GLYPHS.tone));
    expect(Object.keys(ASCII_GLYPHS.kind)).toEqual(Object.keys(GLYPHS.kind));
    const all = [...Object.values(ASCII_GLYPHS.tone), ...Object.values(ASCII_GLYPHS.kind), ASCII_GLYPHS.unknownKind, ASCII_GLYPHS.focusBar];
    for (const glyph of all) expect(glyph).toMatch(/^[\x21-\x7e]$/);
    expect(new Set(Object.values(ASCII_GLYPHS.tone)).size).toBe(7);
  });

  test("every default glyph is one column wide", () => {
    const all = [...Object.values(GLYPHS.tone), ...GLYPHS.spinner, ...Object.values(GLYPHS.kind), GLYPHS.unknownKind, GLYPHS.focusBar, GLYPHS.needsArrow, GLYPHS.ellipsis, "●"];
    for (const glyph of all) expect(displayWidth(glyph)).toBe(1);
  });
});

describe("taskRowText", () => {
  const parts: TaskRowParts = {
    indent: 1,
    glyph: "⤷",
    title: "reviewer",
    shortTitle: "reviewer",
    state: "⠋",
    what: "reading the very long manuscript section about residual statistics",
    badge: "?2",
    needsYou: true,
    origin: "",
    elapsed: "3m12s",
    tone: "running",
    dim: false,
  };

  test("a cut keeps the elapsed time and both needs-you marks, at every width", () => {
    for (let width = 30; width <= 200; width += 1) {
      const row = taskRowText(parts, width);
      expect(displayWidth(row)).toBeLessThanOrEqual(width);
      expect(row.endsWith("3m12s")).toBe(true);
      expect(row).toContain(width < 60 ? "?2 ?" : "?2 ← needs you");
    }
  });

  test("a narrow row flows; a wide row has columns", () => {
    expect(taskRowText(parts, 40)).toBe("     ⤷ reviewer ⠋ reading th… ?2 ? 3m12s");
    expect(displayWidth(taskRowText(parts, 40))).toBe(40);
    expect(taskRowText({ ...parts, origin: "this session" }, 80)).toBe(
      "     ⤷ reviewer            ⠋ reading th… ?2 ← needs you this session       3m12s",
    );
  });

  test("the focus bar is in the gutter and moves nothing", () => {
    const plain = taskRowText(parts, 80);
    const focused = taskRowText(parts, 80, { focused: true });
    expect(focused).toBe(` ▌${plain.slice(2)}`);
    expect(taskRowText(parts, 80, { focused: true, ascii: true }).startsWith(" | ")).toBe(true);
  });

  test("a wide title is cut by columns, not by characters", () => {
    const row = taskRowText({ ...parts, title: "残差の統計を確認するレビュー担当エージェント", badge: "", needsYou: false }, 80);
    expect(displayWidth(row)).toBeLessThanOrEqual(80);
    expect(row).toContain("…");
    expect(row.indexOf("⠋")).toBeGreaterThan(0);
    expect(displayWidth(row.slice(0, row.indexOf("⠋")))).toBe(27);
  });

  test("a deep row keeps room for its title", () => {
    const row = taskRowText({ ...parts, indent: 150, badge: "", needsYou: false }, 80);
    expect(row).toContain("⤷ reviewer");
    expect(row.indexOf("⤷")).toBe(3 + 12);
    expect(taskRowText({ ...parts, indent: 150 }, 40)).toContain("⤷ reviewer");
    expect(taskRowText({ ...parts, indent: 3 }, 80).indexOf("⤷")).toBe(3 + 6);
  });

  test("2026-12-24 (audit WJ-09): a run's version is shown when it fits; when it does not, the name stays whole", () => {
    const log = new Log("s1").task({ id: "workflow:r1", kind: "workflow", title: "fx-alpha-residuals@1.0.0", state: "running", activity: "alpha-fit", progress: { n: 0, m: 2 } });
    const run = partsOf(log, "workflow:r1");
    expect(run).toMatchObject({ title: "wf fx-alpha-residuals@1.0.0", plainTitle: "wf fx-alpha-residuals" });
    // 80 columns: the title cell is 23 columns; the whole title is 29.
    expect(taskRowText(run, 80)).toContain("▶ wf fx-alpha-residuals ");
    expect(taskRowText(run, 80)).not.toContain("…");
    // 120 columns and more: the version fits.
    expect(taskRowText(run, 120)).toContain("▶ wf fx-alpha-residuals@1.0.0 ");
    // A narrow row flows: the version goes before the activity is cut.
    expect(taskRowText(run, 44)).toContain("wf fx-alpha-residuals ");
    expect(taskRowText(run, 44)).toContain("alpha-fit");
    for (let width = 30; width <= 200; width += 1) expect(displayWidth(taskRowText(run, width))).toBeLessThanOrEqual(width);
    // A title without a version, and another kind whose title holds an @, have no second form.
    expect(partsOf(new Log("s1").task({ id: "workflow:r2", kind: "workflow", title: "fit", state: "running" }), "workflow:r2")).not.toHaveProperty("plainTitle");
    expect(partsOf(new Log("s1").task({ id: "job:9", kind: "job", title: "a@b", state: "running" }), "job:9")).not.toHaveProperty("plainTitle");
    expect(partsOf(new Log("s1").task({ id: "workflow:r3", kind: "workflow", title: "@odd", state: "running" }), "workflow:r3")).not.toHaveProperty("plainTitle");
  });

  test("no row has trailing spaces", () => {
    const row = taskRowText({ ...parts, elapsed: "", badge: "", needsYou: false, what: "" }, 120);
    expect(row).toBe("     ⤷ reviewer                        ⠋");
  });
});

describe("renderTaskLines", () => {
  const STATES = ["queued", "running", "waiting", "sleeping", "done", "failed", "stopped"];
  const KINDS = ["agent", "teamup", "role", "loop", "iteration", "workflow", "step", "job", "portal"];
  const TITLES = ["fit", "a title that is much longer than any column of the list", "残差レビュー", "x"];

  /** A random forest of `count` Tasks with Asks on some of them. */
  function forest(seed: number, count: number): Log {
    const rand = rng(seed);
    const log = new Log("s1");
    for (let i = 0; i < count; i += 1) {
      const parentId = i > 0 && rand() < 0.7 ? `k${Math.floor(rand() * i)}` : undefined;
      const startedAt = rand() < 0.8 ? NOW - Math.floor(rand() * 3 * 60 * MIN) : undefined;
      log.task({ id: `k${i}`, parentId, kind: pickOne(rand, KINDS), title: pickOne(rand, TITLES), state: pickOne(rand, STATES), activity: pickOne(rand, [undefined, ...TITLES]), startedAt, endedAt: startedAt === undefined ? undefined : startedAt + 30 * SEC });
      if (rand() < 0.15) log.ask(`q${i}`, NOW - i * SEC, `k${i}`, pickOne(rand, TITLES));
    }
    return log;
  }

  test("no line is wider than the width, whatever the tree and the width", () => {
    for (let seed = 1; seed <= 12; seed += 1) {
      const state = fold(forest(seed, 60), mouse());
      for (const width of [24, 39, 40, 44, 59, 60, 71, 72, 80, 100, 120, 180]) {
        for (const line of renderTaskLines(state, width, OPTIONS)) expect(displayWidth(line)).toBeLessThanOrEqual(width);
      }
    }
  });

  test("every row of the list is printed, one line each, under its header", () => {
    const state = fold(forest(7, 120));
    const sections = taskSections(state, OPTIONS);
    const headers = (["needs", "running", "done"] as const).filter((id) => sections[id].length > 0).length;
    expect(renderTaskLines(state, 80, OPTIONS)).toHaveLength(sectionRows(sections).length + headers);
  });

  test("the cursor marks exactly one row", () => {
    const lines = renderTaskLines(fold(paperReview(), mouse()), 80, { ...OPTIONS, cursor: 3 });
    expect(lines.filter((line) => line.startsWith(" ▌"))).toEqual([expect.stringContaining("job 468124")]);
  });

  test("an empty list and an empty filter result say so", () => {
    expect(renderTaskLines(fold(new Log("s1")), 80, OPTIONS)).toEqual([" · no tasks"]);
    expect(renderTaskLines(fold(paperReview()), 80, { ...OPTIONS, filter: "zzz" })).toEqual([' · no task matches "zzz"']);
  });

  test("taskRow is the text of the row's cells", () => {
    const [ref] = sectionRows(taskSections(fold(paperReview()), OPTIONS));
    if (!ref) throw new Error("no row");
    expect(taskRow(ref, 80, OPTIONS)).toBe(taskRowText(taskRowParts(ref, OPTIONS), 80));
  });
});
