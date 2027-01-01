/** Lane UX-S6b: the viewer as rows (`frame.ts`), over the renderers of the tasks. */

import { describe, expect, test } from "bun:test";
import { rowText } from "../../../r4-console-core/src/render/index";
import { LOADING, VIEWER_KEYS, viewerFooterKeys, viewerFrame } from "../../src/shell2/viewers/frame";
import { KEY } from "../../src/shell2/keys-vocab";
import { openMenu } from "../../src/shell2/menu/model";
import { dagBody } from "../../src/shell2/viewers/render-dag";
import { CONFIRM_PREFIX, KEEP_ID, KEEP_LABEL } from "../../src/shell2/viewers/verbs";
import type { ViewerContent, ViewerLoad, ViewerState, ViewerTarget } from "../../src/shell2/viewers/types";

const LOG: ViewerTarget = { kind: "log", sid: "s1", title: "job 468124", jobId: "468124" };
const lines20 = Array.from({ length: 20 }, (_, i) => `l${i + 1}`).join("\n");

function viewer(target: ViewerTarget, load: ViewerLoad, scroll = 0, follow = false): ViewerState {
  return { target, load, scroll, follow };
}
const ready = (content: ViewerContent): ViewerLoad => ({ phase: "ready", content });
const texts = (state: ViewerState, width: number, height: number, border = true): string[] =>
  viewerFrame(state, { width, height, border }).rows.map(rowText);

test("the footer keys", () => {
  expect(viewerFooterKeys()).toEqual(VIEWER_KEYS);
  expect(VIEWER_KEYS).toEqual(["pgup pgdn scroll", "f5 reload", "esc close"]);
  // 2026-12-24: an open viewer names its verb menu (`read again` is one of
  // its verbs; it named F5), then the scroll keys, or Enter where it has a
  // column beside the Thread, then Esc.
  expect(viewerFooterKeys(viewer(LOG, { phase: "loading" }))).toEqual([". actions", "end follow", "esc close"]);
  expect(viewerFooterKeys(viewer(LOG, { phase: "loading" }), true)).toEqual([". actions", "enter wide", "esc close"]);
  expect(viewerFooterKeys({ ...viewer(LOG, { phase: "loading" }), zoom: true }, true)).toEqual([". actions", "enter side", "esc close"]);
  expect(viewerFooterKeys(viewer(LOG, { phase: "error", message: "boom" }))).toEqual(["f5 retry", "esc close"]);
  // While the verb menu is open the footer is its verbs.
  const menu = { title: "job 468124", selected: 0, items: [{ id: "copy", label: "copy job id", key: "c" }, { id: "reload", label: "read again", key: "r" }] };
  expect(viewerFooterKeys({ ...viewer(LOG, { phase: "loading" }), menu })).toEqual(["enter run", "esc close"]);
});

test("the open verb menu keeps the viewer's last rows; the head and the body above it stay (2026-12-24)", () => {
  const menu = { title: "job 468124", selected: 1, items: [{ id: "copy", label: "copy job id", key: "c" }, { id: "reload", label: "read again", key: "r" }] };
  const open = { ...viewer(LOG, { phase: "ready", content: { kind: "text", text: "one\ntwo\nthree\nfour\nfive" } }), menu };
  const rows = texts(open, 40, 6);
  expect(rows).toHaveLength(6);
  expect(rows[0]).toMatch(/^│ ▤ job 468124 /u);
  expect(rows.slice(3).map((row) => row.trimEnd())).toEqual(["│ . job 468124", "│   c copy job id", "│ ▸ r read again"]);
  // Two body rows are left above the menu, and the window says so (PgDn moves by it).
  expect(viewerFrame(open, { width: 40, height: 6, border: true }).page).toBe(2);
  // A viewer too short for the whole menu keeps its head row and one body row.
  expect(texts(open, 40, 3).map((row) => row.trimEnd())[2]).toBe("│ . job 468124");
});

test("loading and failed reads are one line under the head; the error is cleaned", () => {
  const loading = texts(viewer(LOG, { phase: "loading" }), 60, 3);
  expect(loading[0]).toMatch(/^│ ▤ job 468124 +log · loading$/u);
  expect(loading[0]).toHaveLength(60);
  expect(loading.slice(1)).toEqual([`│⠋ ${LOADING}`, "│"]);
  const failed = texts(viewer(LOG, { phase: "error", message: "boom\x1b[31m\x1b]52;c;eA==\x07" }), 60, 2);
  // 2026-12-30 (rubric-17): the read failed, not the thing: the row says so.
  expect(failed[1]).toBe("│✗ could not load the log: boom · f5 retry");
  expect(failed[0]).toMatch(/log · could not load$/u);
  // A narrow column gives the row to the reason: the footer names the key.
  expect(texts(viewer(LOG, { phase: "error", message: "it is not there" }), 44, 2)[1]).toBe("│✗ could not load the log: it is not there");
  expect(failed.join("")).not.toContain("\x1b");
});

test("a long failure reason wraps under the mark instead of being cut (shell2 parity P16, 2026-12-04)", () => {
  const why = "workflow.not_found: execution fxwf-run-9999 not found in project fx";
  const rows = texts(viewer(LOG, { phase: "error", message: why }), 40, 5);
  expect(rows[1]).toStartWith("│✗ could not load the log:");
  expect(rows.slice(2).some((row) => row.startsWith("│  "))).toBe(true);
  expect(rows.join(" ").replace(/[│\s]+/gu, " ")).toContain("fxwf-run-9999");
});

describe("text bodies", () => {
  test("a followed log shows its tail and says where it is", () => {
    const rows = texts(viewer(LOG, ready({ kind: "text", text: lines20 }), 0, true), 60, 6);
    expect(rows).toHaveLength(6);
    expect(rows[0]).toMatch(/^│ ▤ job 468124 +log · 16–20 of 20 · following$/u);
    expect(rows.slice(1)).toEqual(["│l16", "│l17", "│l18", "│l19", "│l20"]);
  });

  test("scrolled: the window starts at the scroll, clamped to the last page", () => {
    expect(texts(viewer(LOG, ready({ kind: "text", text: lines20 }), 3), 60, 4).slice(1)).toEqual(["│l4", "│l5", "│l6"]);
    expect(texts(viewer(LOG, ready({ kind: "text", text: lines20 }), 99), 60, 4).slice(1)).toEqual(["│l18", "│l19", "│l20"]);
  });

  test("a file has line numbers; a page has no border", () => {
    const file: ViewerTarget = { kind: "file", sid: "s1", title: "fit_out/report.md", path: "fit_out/report.md" };
    const rows = texts(viewer(file, ready({ kind: "text", text: "# Fit\nrms = 0.213\n" })), 80, 4, false);
    expect(rows[0]).toMatch(/^ ▤ fit_out\/report\.md +file · 2 lines$/u);
    expect(rows.slice(1)).toEqual(["1 # Fit", "2 rms = 0.213", ""]);
  });

  test("terminal output is drawn as the terminal left it, with no escape left", () => {
    const term: ViewerTarget = { kind: "terminal", sid: "s1", title: "pytest", blockId: "b1" };
    const raw = "collecting\r\x1b[2Kcollected 4 items\n\x1b[32m4 passed\x1b[0m\x1b]0;title\x07\n";
    const rows = texts(viewer(term, ready({ kind: "text", text: raw })), 40, 3);
    expect(rows.slice(1)).toEqual(["│collected 4 items", "│4 passed"]);
  });

  test("a hostile log never reaches the terminal as a control", () => {
    const rows = viewerFrame(viewer(LOG, ready({ kind: "text", text: "a\x1b]52;c;ZXZpbA==\x07b\x9b2Jc\x07" })), { width: 40, height: 3, border: true }).rows;
    const painted = rows.flatMap((row) => row.spans.map((s) => s.text)).join("");
    expect(/[\x00-\x1f\x7f-\x9f]/.test(painted)).toBe(false);
    expect(painted).toContain("abc␇");
  });
});

describe("diff body", () => {
  test("a diff is cleaned and numbered", () => {
    const diff: ViewerTarget = { kind: "diff", sid: "s1", title: "a.py", path: "a.py" };
    const rows = texts(viewer(diff, ready({ kind: "diff", path: "a.py", diffText: "@@ -1 +1 @@\n-a\x1b[31m\n+b\n" })), 40, 4, false);
    expect(rows.slice(1)).toEqual(["@@ -1 +1 @@", "1   - a", "  1 + b"]);
  });
});

describe("dag body", () => {
  test("a graph is not `following` when End shows its last rows; a plan run is called one (2026-12-25)", () => {
    const text = { kind: "text", text: Array.from({ length: 40 }, (_, at) => `line ${at}`).join("\n") } as unknown as ViewerContent;
    const head = (target: Record<string, unknown>): string => rowText(viewerFrame({ target: { sid: "s1", title: "x", ...target } as ViewerTarget, load: { phase: "ready", content: text }, scroll: 0, follow: true } as ViewerState, { width: 80, height: 10, border: false }).rows[0]!);
    expect(head({ kind: "dag", executionId: "r1" })).toMatch(/run · 32–40 of 40$/u);
    expect(head({ kind: "runlog", executionId: "r1" })).toMatch(/log · 32–40 of 40 · following$/u);
    expect(head({ kind: "planrun", runId: "p1" })).toContain("plan run ·");
  });

  test("step names off the wire are cleaned before they are drawn", () => {
    const dag: ViewerTarget = { kind: "dag", sid: "s1", title: "run r", executionId: "r" };
    const model = {
      runId: "r",
      workflow: "wf\x1b]0;x\x07",
      status: "running",
      steps: [{ name: "fe\x07tch", dependsOn: [], state: "done" as const }],
      linear: true,
      topology: "record" as const,
    };
    const rows = viewerFrame(viewer(dag, ready({ kind: "dag", model })), { width: 44, height: 10, border: true }).rows;
    const painted = rows.flatMap((row) => row.spans.map((s) => s.text)).join("\n");
    expect(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/.test(painted)).toBe(false);
    expect(painted).toContain("fe␇tch");
  });

  test("ESC in serving strings cleaned (ADR-123 slice 5e)", () => {
    const dag: ViewerTarget = { kind: "dag", sid: "s1", title: "run r", executionId: "r" };
    const model = {
      runId: "r",
      workflow: "wf",
      status: "running",
      steps: [{ name: "a", dependsOn: [], state: "running" as const, serve: { state: "waiting" as const, text: "PLANNED m\x1b]0;x\x07" } }],
      linear: true,
      topology: "record" as const,
      serving: {
        summary: "serving 0/1 ready\x1b[2J",
        rows: [{ state: "failed" as const, text: "FAILED sam\x1b[31m3.1\x07" }],
        note: "",
        asOfRunEnd: false,
        live: false,
      },
    };
    const rows = viewerFrame(viewer(dag, ready({ kind: "dag", model })), { width: 80, height: 12, border: true }).rows;
    const painted = rows.flatMap((row) => row.spans.map((s) => s.text)).join("\n");
    expect(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/.test(painted)).toBe(false);
    expect(painted).toContain("FAILED sam3.1");
    expect(painted).toContain("PLANNED m");
  });
});

describe("citation body", () => {
  test("a citation's text is cleaned and wrapped", () => {
    const cite: ViewerTarget = { kind: "citation", sid: "s1", title: "S1", citeSid: "S1" };
    const citation = { title: "Smith\x07", sourceId: "src", artifactId: "", text: "passage \x1b[1mbold\x1b[0m", chunks: [] };
    const rows = texts(viewer(cite, ready({ kind: "citation", citation })), 40, 6, false);
    expect(rows.slice(1, 5)).toEqual(["Smith␇", "source src", "", "passage bold"]);
  });
});

describe("the run viewers in the frame (lane runs, 2026-12-24)", () => {
  const dag: ViewerTarget = { kind: "dag", sid: "s1", title: "run r", executionId: "r" };
  const steps = Array.from({ length: 30 }, (_, i) => ({ name: `s${String(i + 1).padStart(2, "0")}`, dependsOn: i === 0 ? [] : [`s${String(i).padStart(2, "0")}`], state: (i < 20 ? "done" : i === 20 ? "running" : "waiting") as "done" | "running" | "waiting", ...(i === 20 ? { status: "running" } : {}) }));
  const long = { runId: "r", workflow: "wf", status: "running", steps, linear: true, topology: "definition" as const };

  test("a live run keeps its running step on screen, with as much of the head above it as fits", () => {
    const frame = viewerFrame(viewer(dag, ready({ kind: "dag", model: long })), { width: 30, height: 11, border: false });
    const rows = frame.rows.map(rowText);
    // 10 body rows: the running step and the two rows under it are the last ones.
    expect(rows.map((row) => row.trim())).toContain("⠋ s21 ← s20");
    expect(rows.at(-3)?.trim()).toBe("⠋ s21 ← s20");
    expect(frame.top).toBeGreaterThan(0);
    // The user scrolled: the viewer stays where they put it.
    const moved = viewerFrame({ ...viewer(dag, ready({ kind: "dag", model: long }), 0), moved: true }, { width: 30, height: 11, border: false });
    expect(moved.top).toBe(0);
    expect(moved.rows.map(rowText)[1]).toBe("wf · running · r");
    // A page tall enough for the running step is not scrolled at all.
    expect(viewerFrame(viewer(dag, ready({ kind: "dag", model: long })), { width: 30, height: 120, border: false }).top).toBe(0);
    // A run that ended has no step to follow: its head is what is shown.
    const ended = { ...long, status: "succeeded", steps: steps.map((step) => ({ ...step, state: "done" as const })) };
    expect(viewerFrame(viewer(dag, ready({ kind: "dag", model: ended })), { width: 30, height: 11, border: false }).top).toBe(0);
  });

  test("2026-12-24: while the whole drawing is on the first page the head stays, whatever row the running step has in the list", () => {
    // Five steps at 80x24 (20 body rows): the drawing ends inside the page and marks the waiting step;
    // its row of the list is below the page. Following it scrolled the head, with the gate that waits, away.
    const five = ["fetch", "prep", "train", "report", "eval"].map((name, i, all) => ({ name, dependsOn: i === 0 ? [] : [all[i - 1]!], state: (i < 2 ? "done" : i === 2 ? "needsYou" : "waiting") as "done" | "needsYou" | "waiting", ...(i < 3 ? { status: i === 2 ? "waiting_approval" : "succeeded", seconds: 42 } : {}) }));
    const gated = { runId: "r", workflow: "wf", status: "waiting_approval", steps: five, linear: true, topology: "definition" as const, attention: { kind: "gate" as const, step: "train" }, facts: { user: "fx-user", project: "fx" } };
    const body = dagBody(gated, 80);
    expect(body.drawnTo).toBeLessThan(20);
    expect(body.anchor! + 3).toBeGreaterThan(20);
    const frame = viewerFrame(viewer(dag, ready({ kind: "dag", model: gated })), { width: 80, height: 21, border: false });
    expect(frame.top).toBe(0);
    expect(frame.rows.map(rowText).join("\n")).toContain("? waiting for your approval at train");
    // A drawing taller than the page (the 30-step run above) is followed as before.
    expect(dagBody(long, 30).drawnTo).toBeGreaterThan(10);
  });

  test("the head names the kind in words; the elapsed time counts by the clock the frame is given", () => {
    const model = { ...long, steps: steps.slice(0, 2), facts: { startedAt: 1_000_000 } };
    const rows = viewerFrame(viewer(dag, ready({ kind: "dag", model })), { width: 60, height: 6, border: false, now: 1_000_000 + 95_000 }).rows.map(rowText);
    expect(rows[0]).toMatch(/^ ▤ run r +run · 1–5 of \d+$/u);
    expect(rows[1]).toBe("wf · running · 1m35s · r");
    const log: ViewerTarget = { kind: "runlog", sid: "s1", title: "run r", executionId: "r" };
    expect(texts(viewer(log, ready({ kind: "text", text: "a\nb" })), 60, 4, false)[0]).toMatch(/^ ▤ run r +log · 2 lines$/u);
  });

  test("the footer of a question names Enter and Esc, not its answers after the actions key", () => {
    const state = viewer(dag, ready({ kind: "dag", model: long }));
    const question = openMenu("stop run r? it cannot be resumed", [{ id: `${CONFIRM_PREFIX}stop`, label: "stop the run" }, { id: KEEP_ID, label: KEEP_LABEL }]);
    expect(viewerFooterKeys({ ...state, menu: question! })).toEqual([KEY.run, KEY.close]);
    // Every menu has this footer, a short one too (2026-12-25).
    const short = openMenu("run r", [{ id: "copy", label: "copy run id" }, { id: "reload", label: "read again" }]);
    expect(viewerFooterKeys({ ...state, menu: short! })).toEqual([KEY.run, KEY.close]);
  });

  test("Esc goes back, and the footer says so, in a viewer opened from another", () => {
    const from = viewer(dag, ready({ kind: "dag", model: long }));
    const traces: ViewerTarget = { kind: "traces", sid: "s1", title: "run r", scope: "execution", id: "r" };
    expect(viewerFooterKeys({ ...viewer(traces, { phase: "loading" }), back: from })).toEqual([". actions", "pgup pgdn scroll", "esc back"]);
    expect(viewerFooterKeys({ ...viewer(traces, { phase: "error", message: "x" }), back: from })).toEqual(["f5 retry", "esc back"]);
    // A run's log is read at its end, like a job's.
    const log: ViewerTarget = { kind: "runlog", sid: "s1", title: "run r", executionId: "r" };
    expect(viewerFooterKeys(viewer(log, { phase: "loading" }))).toEqual([". actions", "end follow", "esc close"]);
  });

  test("everything a run's record, traces and results say is cleaned before it is drawn", () => {
    const evil = "x\x1b]52;c;ZXZpbA==\x07\x1b[2J";
    const model = {
      ...long,
      steps: [{ name: "a", dependsOn: [], state: "failed" as const, status: `failed${evil}`, detail: `job${evil}`, error: `OOM${evil}` }],
      note: `note${evil}`,
      facts: { user: `u${evil}`, project: `p${evil}`, digest: `d${evil}`, jobId: `j${evil}` },
      attention: { kind: "failed" as const, step: `a${evil}`, error: `e${evil}` },
    };
    const traces = { of: `run${evil}`, total: 1, rows: [{ step: `s${evil}`, type: `t${evil}`, status: `failed${evil}`, tools: 0, artifacts: 0, retrievals: 0, model: `m${evil}`, jobId: `j${evil}`, attempt: `a${evil}`, traceId: `tr${evil}`, error: `err${evil}` }] };
    const results = { executionId: `r${evil}`, native: true, facts: [{ label: `l${evil}`, value: `v${evil}` }], outputs: [{ name: `n${evil}`, key: `k${evil}`, facts: [`f${evil}`] }], total: 1, error: `e${evil}`, downloaded: [`d${evil}`], destination: `dest${evil}` };
    const contents: ViewerContent[] = [{ kind: "dag", model }, { kind: "traces", traces }, { kind: "results", results }];
    for (const content of contents) {
      const rows = viewerFrame(viewer(dag, ready(content)), { width: 80, height: 40, border: true }).rows;
      const painted = rows.flatMap((row) => row.spans.map((s) => s.text)).join("\n");
      expect(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/.test(painted)).toBe(false);
    }
  });
});

test("a run whose read failed is not called a failed run, and its id is never cut in two (UX review 2026-12-30, rubric-17)", () => {
  const run: ViewerTarget = { kind: "dag", sid: "s1", title: "run wf-fixture-01", executionId: "wf-fixture-01" } as ViewerTarget;
  const rows = texts(viewer(run, { phase: "error", message: "workflow.not_found: execution wf-fixture-01 not found" }), 45, 5);
  expect(rows[0]).toMatch(/^│ ▤ run wf-fixture-01 +run · could not load$/u);
  expect(rows[0]).not.toContain("failed");
  expect(rows[1]).toBe("│✗ could not load the run:");
  // Wrapped at words: the id is whole on its row.
  expect(rows.slice(2, 4)).toEqual(["│  workflow.not_found: execution", "│  wf-fixture-01 not found"]);
  for (const row of rows) expect(row.length).toBeLessThanOrEqual(45);
});
