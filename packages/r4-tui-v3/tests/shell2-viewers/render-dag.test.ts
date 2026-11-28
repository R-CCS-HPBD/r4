/** Lane UX-S6b, task ux-s6b-04: the DAG body, one glyph table for graph and list. */

import { describe, expect, test } from "bun:test";
import { type Line, span, stateGlyph, truncateSpans } from "../../../r4-console-core/src/render/index";
import { renderDag } from "../../src/lib/dag-layout";
import { NO_STEPS, dagLines, stepGlyph } from "../../src/shell2/viewers/render-dag";
import type { DagModel } from "../../src/shell2/viewers/types";

const MODEL: DagModel = {
  runId: "fxwf-run-0001",
  workflow: "fx-pipeline",
  status: "running",
  steps: [
    { name: "fetch", dependsOn: [], state: "done" },
    { name: "prep", dependsOn: ["fetch"], state: "done" },
    { name: "train", dependsOn: ["prep"], state: "running" },
    { name: "report", dependsOn: ["prep"], state: "waiting" },
  ],
  linear: false,
  topology: "definition",
};

const text = (line: Line | undefined): string => (line ? line.spans.map((s) => s.text).join("") : "<none>");

describe("stepGlyph", () => {
  test("is the core's state glyph, ASCII and spinner frame included", () => {
    expect(stepGlyph({ state: "done" })).toBe(stateGlyph("done"));
    expect(stepGlyph({ state: "running" }, { spinnerFrame: 3 })).toBe(stateGlyph("running", { spinnerFrame: 3 }));
    expect(stepGlyph({ state: "failed" }, { ascii: true })).toBe("x");
    expect(stepGlyph({ state: "waiting" }, { ascii: true })).toBe("o");
  });
});

describe("dagLines", () => {
  test("summary, the drawing, then the list; the drawing's labels carry the list's glyphs", () => {
    const lines = dagLines(MODEL, 60);
    const labelFor = (name: string): string => `${stepGlyph(MODEL.steps.find((s) => s.name === name)!)} ${name}`;
    const steps = MODEL.steps.map((s) => ({ name: s.name, depends_on: [...s.dependsOn] }));
    const drawing = renderDag(steps, { maxWidth: 60, labelMax: 28, labelFor });
    expect(drawing.fits).toBe(true);
    expect(lines[0]).toEqual({
      spans: [span("fx-pipeline", "bold"), span(" · running", "dim"), span(" · 4 steps", "dim")],
    });
    expect(lines[1]).toEqual({ spans: [] });
    const drawn = lines.slice(2, 2 + drawing.lines.length).map(text);
    expect(drawn).toEqual(drawing.lines.map((l) => l.trimEnd()));
    expect(drawn.join("\n")).toContain("✓ fetch");
    expect(drawn.join("\n")).toContain("⠋ train");
    const list = lines.slice(2 + drawing.lines.length);
    expect(list).toEqual([
      { spans: [] },
      { spans: [span("✓", "done"), span(" fetch")] },
      { spans: [span("✓", "done"), span(" prep"), span(" ← fetch", "dim")] },
      { spans: [span("⠋", "running"), span(" train"), span(" ← prep", "dim")] },
      { spans: [span("◦", "waiting"), span(" report"), span(" ← prep", "dim")] },
    ]);
  });

  test("ASCII glyphs in both the drawing and the list", () => {
    const all = dagLines(MODEL, 60, { ascii: true }).map(text).join("\n");
    expect(all).toContain("+ fetch");
    expect(all).toContain("* train");
    expect(all).not.toContain("✓");
  });

  test("too narrow for any budget: no drawing, the list is cut to the width", () => {
    const lines = dagLines(MODEL, 12);
    expect(lines).toHaveLength(6);
    expect(lines[1]).toEqual({ spans: [] });
    expect(lines[3]).toEqual({ spans: truncateSpans([span("✓", "done"), span(" prep"), span(" ← fetch", "dim")], 12) });
    for (const line of lines) expect(Bun.stringWidth(text(line))).toBeLessThanOrEqual(12);
  });

  test("review: wide step names get no drawing (it would be misaligned and wider than the column); the list stays", () => {
    const wide: DagModel = {
      ...MODEL,
      steps: [
        { name: "前処理データ", dependsOn: [], state: "done" },
        { name: "学習モデル", dependsOn: ["前処理データ"], state: "running" },
        { name: "評価レポート", dependsOn: ["前処理データ"], state: "waiting" },
      ],
    };
    const lines = dagLines(wide, 30);
    for (const line of lines) expect(Bun.stringWidth(text(line))).toBeLessThanOrEqual(30);
    expect(lines.map(text).join("\n")).not.toContain("[ ");
    expect(lines.slice(1).map(text)).toEqual(["", "✓ 前処理データ", "⠋ 学習モデル ← 前処理データ", "◦ 評価レポート ← 前処理データ"]);
  });

  test("no step: the summary and one dim line", () => {
    const empty: DagModel = { ...MODEL, workflow: "", status: "", steps: [], linear: true };
    expect(dagLines(empty, 40)).toEqual([
      { spans: [span("fxwf-run-0001", "bold"), span(" · 0 steps", "dim")] },
      { spans: [span(NO_STEPS, "dim")] },
    ]);
  });

  test("a linear model of more than one step says so in the summary", () => {
    const linear: DagModel = { ...MODEL, linear: true, steps: MODEL.steps.slice(0, 2) };
    expect(dagLines(linear, 60)[0]).toEqual({
      spans: [span("fx-pipeline", "bold"), span(" · running", "dim"), span(" · 2 steps", "dim"), span(" · linear", "dim")],
    });
  });
});
