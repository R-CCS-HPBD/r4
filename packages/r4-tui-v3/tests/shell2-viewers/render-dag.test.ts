/** Lane UX-S6b, task ux-s6b-04: the DAG body, one glyph table for graph and list. */

import { describe, expect, test } from "bun:test";
import { type Line, asciiRow, span, stateGlyph } from "../../../r4-console-core/src/render/index";
import { renderDag } from "../../src/lib/dag-layout";
import { GATE_HINT, NO_STEPS, WIDE_FROM, dagBody, dagLines, shortRunId, stepCountText, stepGlyph } from "../../src/shell2/viewers/render-dag";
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
  test("the head, the count line, the drawing, then the list; the drawing's labels carry the list's glyphs", () => {
    const lines = dagLines(MODEL, 60);
    const labelFor = (name: string): string => `${stepGlyph(MODEL.steps.find((s) => s.name === name)!)} ${name}`;
    const steps = MODEL.steps.map((s) => ({ name: s.name, depends_on: [...s.dependsOn] }));
    const drawing = renderDag(steps, { maxWidth: 60, labelMax: 28, labelFor });
    expect(drawing.fits).toBe(true);
    // 2026-12-24 (WJ-09): the head is the run's identity, the count its own row.
    expect(lines[0]).toEqual({ spans: [span("fx-pipeline", "bold"), span(" · ", "dim"), span("running", "running"), span(" · ", "dim"), span("fxwf-run-0001", "dim")] });
    expect(text(lines[1])).toBe("4 steps · ✓ 2 ⠋ 1 ◦ 1");
    expect(lines[2]).toEqual({ spans: [] });
    const drawn = lines.slice(3, 3 + drawing.lines.length).map(text);
    expect(drawn).toEqual(drawing.lines.map((l) => l.trimEnd()));
    expect(drawn.join("\n")).toContain("✓ fetch");
    expect(drawn.join("\n")).toContain("⠋ train");
    const list = lines.slice(3 + drawing.lines.length);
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
    // 2026-12-25: the boxes, lines and arrows of the drawing too.
    const painted = dagLines(MODEL, 60, { ascii: true }).map((line) => text(asciiRow(line)));
    expect(painted.filter((row) => /[^\x20-\x7e]/u.test(row))).toEqual([]);
    expect(painted.join("\n")).toContain("[ + fetch ]");
  });

  test("too narrow for any budget: no drawing; a row wider than the column wraps, nothing is cut", () => {
    const lines = dagLines(MODEL, 12);
    const rows = lines.map(text);
    for (const row of rows) expect(Bun.stringWidth(row)).toBeLessThanOrEqual(12);
    expect(rows.join("\n")).not.toContain("[ ");
    expect(rows.join("\n")).not.toContain("…");
    // Every character of the head and of each step is on some row (a word
    // longer than the row is broken, never dropped).
    const packed = rows.join("").replace(/\s+/g, "");
    for (const word of ["fx-pipeline", "running", "fxwf-run-0001", "4steps", "✓2⠋1◦1", "✓fetch", "✓prep←fetch", "⠋train←prep", "◦report←prep"]) expect(packed).toContain(word);
    // A step that fits stays one row with its styles; a later row of a wrapped one hangs two columns in.
    expect(lines).toContainEqual({ spans: [span("✓", "done"), span(" fetch")] });
    expect(rows).toContain("⠋ train ←");
    expect(rows).toContain("  prep");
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
    const rows = lines.map(text);
    expect(rows.slice(rows.indexOf(""))).toEqual(["", "✓ 前処理データ", "⠋ 学習モデル ← 前処理データ", "◦ 評価レポート ← 前処理データ"]);
  });

  test("no step: the head, the count and one dim line", () => {
    const empty: DagModel = { ...MODEL, workflow: "", status: "", steps: [], linear: true };
    expect(dagLines(empty, 40)).toEqual([{ spans: [span("fxwf-run-0001", "bold")] }, { spans: [span("0 steps", "dim")] }, { spans: [span(NO_STEPS, "dim")] }]);
  });

  test("a linear model of more than one step says so on the count line, only with a definition", () => {
    const linear: DagModel = { ...MODEL, linear: true, steps: MODEL.steps.slice(0, 2) };
    expect(text(dagLines(linear, 60)[1])).toBe("2 steps · ✓ 2 · linear");
    // WJ-21 (2026-12-24): a chain drawn from the record is not "linear": the note says why it is a chain.
    const record: DagModel = { ...linear, topology: "record", note: "drawn from the run's record, in its order: the definition could not be read (workflow.not_found)" };
    const rows = dagLines(record, 120).map(text);
    expect(rows[1]).toBe("2 steps · ✓ 2");
    expect(rows[2]).toBe("drawn from the run's record, in its order: the definition could not be read (workflow.not_found)");
  });
});

describe("dagLines: the run's identity and state (WJ-09, WJ-04, 2026-12-24)", () => {
  const AT = Date.UTC(2026, 11, 4, 9, 0);
  const FULL: DagModel = {
    ...MODEL,
    label: "fx-pipeline@1.2.0",
    outputs: 3,
    facts: { startedAt: AT, user: "fx-user", project: "fx", digest: "3f9a1c0de4b7", jobId: "fx-job-1", percent: 40, done: 2, total: 7 },
  };

  test("the head: name@version, the status, the elapsed time by the clock given, the id; then who, where and what code", () => {
    const rows = dagLines(FULL, 120, { now: AT + 8 * 60_000 }).map(text);
    expect(rows[0]).toBe("fx-pipeline@1.2.0 · running · 8m00s · fxwf-run-0001");
    expect(rows[1]).toBe("started 2026-12-04 09:00 · by fx-user · project fx · code 3f9a1c0de4b7 · job fx-job-1");
    // The user's clock, not UTC, when the offset is known.
    expect(dagLines(FULL, 120, { utcOffsetMin: 540 }).map(text)[1]).toStartWith("started 2026-12-04 18:00");
    // No clock, a live run: no elapsed time is made up.
    expect(dagLines(FULL, 120).map(text)[0]).toBe("fx-pipeline@1.2.0 · running · fxwf-run-0001");
    // An ended run needs no clock.
    const ended: DagModel = { ...FULL, status: "succeeded", facts: { ...FULL.facts, finishedAt: AT + 406_000 } };
    expect(dagLines(ended, 120).map(text)[0]).toBe("fx-pipeline@1.2.0 · succeeded · 6m46s · fxwf-run-0001");
  });

  test("a long id is cut to 12 characters in the head (the copy verb has it whole)", () => {
    expect(shortRunId("fxwf-run-0001")).toBe("fxwf-run-0001");
    expect(shortRunId("0123456789abcdef0123")).toBe("0123456789ab");
  });

  test("the count is the record's own total: a 7-step run with 4 steps reported does not read 4 steps", () => {
    expect(stepCountText(FULL)).toBe("7 steps, 4 reported");
    expect(stepCountText(MODEL)).toBe("4 steps");
    expect(dagLines(FULL, 120).map(text)[2]).toBe("7 steps, 4 reported · ✓ 2 ⠋ 1 ◦ 1 · 40%");
  });

  test("a row breaks between two parts, never inside one", () => {
    const rows = dagLines(FULL, 45, { now: AT + 8 * 60_000 }).map(text);
    expect(rows.slice(0, 6)).toEqual([
      "fx-pipeline@1.2.0 · running · 8m00s",
      "  fxwf-run-0001",
      "started 2026-12-04 09:00 · by fx-user",
      "  project fx · code 3f9a1c0de4b7",
      "  job fx-job-1",
      "7 steps, 4 reported · ✓ 2 ⠋ 1 ◦ 1 · 40%",
    ]);
  });

  test("a step that waits at a gate: a state row under the facts that names the step and the way to answer", () => {
    const gate: DagModel = { ...FULL, status: "waiting_approval", attention: { kind: "gate", step: "train" }, steps: FULL.steps.map((s) => (s.name === "train" ? { ...s, state: "needsYou", status: "waiting_approval" } : s)) };
    const lines = dagLines(gate, 120);
    const rows = lines.map(text);
    expect(rows[0]).toBe("fx-pipeline@1.2.0 · waiting for approval · fxwf-run-0001");
    expect(rows[2]).toBe(`? waiting for your approval at train · ${GATE_HINT}`);
    expect(lines[2]?.spans[0]).toEqual(span("? ", "needsYou"));
    expect(rows).toContain("? train ← prep   waiting for approval");
    // The gate is what the viewer keeps on screen.
    expect(dagBody(gate, 120).anchor).toBe(rows.indexOf("? train ← prep   waiting for approval"));
  });

  test("a failed run: the step and the first line of its error on the state row; the whole error under the step", () => {
    const failed: DagModel = {
      ...MODEL,
      status: "failed",
      attention: { kind: "failed", step: "train", error: "CUDA out of memory" },
      steps: [
        { name: "fetch", dependsOn: [], state: "done", status: "succeeded", seconds: 42 },
        { name: "train", dependsOn: ["fetch"], state: "failed", status: "failed", seconds: 275, detail: "job 4712", error: "CUDA out of memory: tried to allocate 2.4 GiB\nTraceback (most recent call last)" },
      ],
    };
    const narrow = dagLines(failed, 60);
    expect(text(narrow[1])).toBe("✗ failed at train: CUDA out of memory");
    expect(narrow.slice(-6, -2).map(text)).toEqual(["✓ fetch", "    42s", "✗ train ← fetch", "    failed · 4m35s · job 4712"]);
    expect(narrow.slice(-2).map(text)).toEqual(["    CUDA out of memory: tried to allocate 2.4 GiB", "    Traceback (most recent call last)"]);
    expect(narrow.at(-1)?.spans.at(-1)?.style).toBe("failed");
    // From WIDE_FROM columns the detail is beside the name, the error under it in that column.
    const wide = dagLines(failed, 110).map(text);
    expect(wide.slice(-3)).toEqual(["✓ fetch          42s", "✗ train ← fetch  failed · 4m35s · job 4712", "                 CUDA out of memory: tried to allocate 2.4 GiB Traceback (most recent call last)"]);
    expect(dagBody(failed, 110).anchor).toBeUndefined();
  });

  test("a stop that was asked for says so", () => {
    const rows = dagLines({ ...MODEL, attention: { kind: "stopping" } }, 60).map(text);
    expect(rows[1]).toBe("■ stop requested: waiting for the run to end");
  });

  test("a running step counts from its start by the clock given; the anchor is its row", () => {
    const live: DagModel = { ...MODEL, steps: MODEL.steps.map((s) => (s.name === "train" ? { ...s, status: "running", startedAt: 1_000_000 } : s)) };
    const body = dagBody(live, 60, { now: 1_095_000 });
    const rows = body.lines.map(text);
    expect(rows.slice(-4)).toEqual(["✓ prep ← fetch", "⠋ train ← prep", "    running · 1m35s", "◦ report ← prep"]);
    expect(body.anchor).toBe(rows.indexOf("⠋ train ← prep"));
    expect(dagLines(live, 60).map(text)).toContain("    running");
  });

  test("the results row names the count and the verb that shows them", () => {
    expect(dagLines(FULL, 120).map(text).slice(-2)).toEqual(["", "results: 3 artifacts · . results shows them"]);
  });
});

describe("dagLines: run detail (shell2 parity D7, 2026-12-04)", () => {
  const DETAILED: DagModel = {
    ...MODEL,
    label: "fx-pipeline@1.2.0",
    cost: "cost (sacct-measured): gpu 3.0s",
    steps: [
      { name: "fetch", dependsOn: [], state: "done", detail: "12s · gpu 3.0s · job 4711" },
      { name: "train", dependsOn: ["fetch"], state: "failed", status: "failed", detail: "job 4712", error: "OOM" },
    ],
  };

  test("the head names the pinned version; the count line counts the steps by state", () => {
    const rows = dagLines(DETAILED, 120).map(text);
    expect(rows[0]).toBe("fx-pipeline@1.2.0 · running · fxwf-run-0001");
    expect(rows[1]).toBe("2 steps · ✓ 1 ✗ 1");
    expect(text(dagLines(DETAILED, 120, { ascii: true })[1])).toBe("2 steps · + 1 x 1");
  });

  test("each step has its detail (a failure styled failed); the cost line closes the body", () => {
    const narrow = dagLines(DETAILED, 60);
    const at = narrow.findIndex((line) => text(line) === "✓ fetch");
    expect(narrow[at + 1]).toEqual({ spans: [span("    "), span("12s · gpu 3.0s · job 4711", "dim")] });
    expect(narrow[at + 3]).toEqual({ spans: [span("    "), span("failed · job 4712", "failed")] });
    expect(narrow[at + 4]).toEqual({ spans: [span("    "), span("OOM", "failed")] });
    expect(narrow.slice(-2).map(text)).toEqual(["", "cost (sacct-measured): gpu 3.0s"]);
    // Beside the name from WIDE_FROM columns: the whole page is used.
    expect(dagLines(DETAILED, WIDE_FROM).map(text)).toContain("✓ fetch          12s · gpu 3.0s · job 4711");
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

  test("the count line shows serving 1/2 ready", () => {
    expect(text(dagLines(SERVED, 120)[1])).toBe("3 steps · ✓ 1 ⠋ 2 · serving 1/2 ready");
    expect(text(dagLines(MODEL, 120)[1])).not.toContain("serving");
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
    // 2026-12-24: from WIDE_FROM columns the badge is in the detail column.
    expect(wide).toContain("⠋ train ← fetch  ⇢ ● READY sam3.1/fp16 1h12m left");
    const narrow = dagLines(SERVED, 40).map(text);
    expect(narrow.every((line) => line.length <= 40)).toBe(true);
    // 2026-12-24: a row wider than the column wraps under its words; it was cut with `…`.
    expect(narrow.join("\n")).not.toContain("…");
    const at = narrow.findIndex((line) => line.startsWith(" ● READY sam3.1/fp16 1h12m left"));
    expect(`${narrow[at]}\n${narrow[at + 1]}`).toBe(" ● READY sam3.1/fp16 1h12m left ·\n   keep:run");
  });

  test("state word survives truncation", () => {
    const narrow = dagLines(SERVED, 30).map(text);
    expect(narrow.find((line) => line.startsWith(" ◦ PROVISIONING"))).toBeDefined();
    // 2026-12-24: under WIDE_FROM columns the badge is a row of its own under the step.
    expect(narrow[narrow.indexOf("⠋ eval ← fetch") + 1]).toStartWith("    ⇢ ◦ WAITING");
  });

  test("ascii glyphs", () => {
    const lines = dagLines(SERVED, 120, { ascii: true }).map(text);
    expect(lines).toContain(" * READY sam3.1/fp16 1h12m left · keep:run");
    expect(lines).toContain(" o PROVISIONING qwen3-32b window@ready · keep:run (default)");
    expect(lines).toContain("* train ← fetch  ⇢ * READY sam3.1/fp16 1h12m left");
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
