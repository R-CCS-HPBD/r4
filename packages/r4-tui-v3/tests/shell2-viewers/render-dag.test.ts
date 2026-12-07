/** Lane UX-S6b, task ux-s6b-04: the DAG body, one glyph table for graph and list. */

import { describe, expect, test } from "bun:test";
import { type Line, span, stateGlyph, truncateSpans } from "../../../r4-console-core/src/render/index";
import { renderDag } from "../../src/lib/dag-layout";
import { NO_STEPS, dagLines, graphCount, stepGlyph } from "../../src/shell2/viewers/render-dag";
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
      spans: [span("fx-pipeline", "bold"), span(" · running", "dim"), span(" · graph (4 steps · ✓ 2 ⠋ 1 ◦ 1)", "dim")],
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
      spans: [span("fx-pipeline", "bold"), span(" · running", "dim"), span(" · graph (2 steps · ✓ 2)", "dim"), span(" · linear", "dim")],
    });
  });
});

describe("dagLines: run detail (shell2 parity D7, 2026-12-04)", () => {
  const DETAILED: DagModel = {
    ...MODEL,
    label: "fx-pipeline@1.2.0 · 3f2a9c1d0b7e",
    cost: "cost (sacct-measured): gpu 3.0s",
    steps: [
      { name: "fetch", dependsOn: [], state: "done", detail: "12s · gpu 3.0s · job 4711" },
      { name: "train", dependsOn: ["fetch"], state: "failed", detail: "job 4712 · OOM" },
    ],
  };

  test("the summary names the pinned version and digest and counts the steps by state", () => {
    expect(text(dagLines(DETAILED, 120)[0])).toBe("fx-pipeline@1.2.0 · 3f2a9c1d0b7e · running · graph (2 steps · ✓ 1 ✗ 1)");
    expect(graphCount({ steps: [] })).toBe("0 steps");
    expect(graphCount(DETAILED, { ascii: true })).toBe("graph (2 steps · + 1 x 1)");
  });

  test("each step row ends with its detail (a failure styled failed); the cost line closes the body", () => {
    const lines = dagLines(DETAILED, 120);
    const fetch = lines.find((line) => text(line).startsWith("✓ fetch"));
    const train = lines.find((line) => text(line).startsWith("✗ train"));
    expect(fetch?.spans.at(-1)).toEqual(span(" · 12s · gpu 3.0s · job 4711", "dim"));
    expect(train?.spans.at(-1)).toEqual(span(" · job 4712 · OOM", "failed"));
    expect(lines.slice(-2).map(text)).toEqual(["", "cost (sacct-measured): gpu 3.0s"]);
  });
});

describe("dagLines: serving (ADR-123 slice 5e, 2026-12-05)", () => {
  const SERVED: DagModel = {
    ...MODEL,
    cost: "cost (sacct-measured): gpu 3.0s",
    steps: [
      { name: "fetch", dependsOn: [], state: "done", detail: "12s" },
      { name: "train", dependsOn: ["fetch"], state: "running", serve: { state: "runningStatic", text: "READY sam3.1/fp16 1h12m left" } },
      { name: "eval", dependsOn: ["fetch"], state: "running", serve: { state: "waiting", text: "WAITING qwen3-32b · PROVISIONING · gives up in 40m" } },
    ],
    serving: {
      summary: "serving 1/2 ready",
      rows: [
        { state: "runningStatic", text: "READY sam3.1/fp16 1h12m left · keep:run" },
        { state: "waiting", text: "PROVISIONING qwen3-32b window@ready · keep:run (default)" },
      ],
      note: "",
      asOfRunEnd: false,
      live: false,
    },
  };

  test("summary shows serving 1/2 ready", () => {
    expect(text(dagLines(SERVED, 120)[0])).toBe("fx-pipeline · running · graph (3 steps · ✓ 1 ⠋ 2) · serving 1/2 ready");
    expect(text(dagLines(MODEL, 120)[0])).not.toContain("serving");
  });

  test("serving section at 40 and 120 cols", () => {
    const wide = dagLines(SERVED, 120).map(text);
    expect(wide.slice(-6)).toEqual([
      "",
      "serving",
      " ● READY sam3.1/fp16 1h12m left · keep:run",
      " ◦ PROVISIONING qwen3-32b window@ready · keep:run (default)",
      "",
      "cost (sacct-measured): gpu 3.0s",
    ]);
    expect(wide).toContain("⠋ train ← fetch ⇢ ● READY sam3.1/fp16 1h12m left");
    const narrow = dagLines(SERVED, 40).map(text);
    expect(narrow.every((line) => line.length <= 40)).toBe(true);
    expect(narrow).toContain(" ● READY sam3.1/fp16 1h12m left · keep:…");
  });

  test("state word survives truncation", () => {
    const narrow = dagLines(SERVED, 30).map(text);
    expect(narrow.find((line) => line.startsWith(" ◦ PROVISIONING"))).toBeDefined();
    expect(narrow.find((line) => line.startsWith("⠋ eval ← fetch ⇢ ◦ WAITING"))).toBeDefined();
  });

  test("ascii glyphs", () => {
    const lines = dagLines(SERVED, 120, { ascii: true }).map(text);
    expect(lines).toContain(" * READY sam3.1/fp16 1h12m left · keep:run");
    expect(lines).toContain(" o PROVISIONING qwen3-32b window@ready · keep:run (default)");
    expect(lines).toContain("* train ← fetch ⇢ * READY sam3.1/fp16 1h12m left");
  });

  test("endpoint row never spins", () => {
    for (const spinnerFrame of [0, 3, 7]) {
      const lines = dagLines(SERVED, 120, { spinnerFrame }).map(text);
      expect(lines).toContain(" ● READY sam3.1/fp16 1h12m left · keep:run");
    }
    const row = dagLines(SERVED, 120).find((line) => text(line).startsWith(" ● READY"));
    expect(row?.spans[1]).toEqual(span("●", "running"));
  });

  test("a note replaces the rows; as of run end names the header", () => {
    const note = { ...SERVED, serving: { ...SERVED.serving!, rows: [], note: "serving: detail unavailable (server error)" } };
    expect(dagLines(note, 120).map(text).slice(-4)).toEqual(["", "serving: detail unavailable (server error)", "", "cost (sacct-measured): gpu 3.0s"]);
    const ended = { ...SERVED, serving: { ...SERVED.serving!, asOfRunEnd: true } };
    expect(dagLines(ended, 120).map(text)).toContain("serving (as of run end)");
  });
});
