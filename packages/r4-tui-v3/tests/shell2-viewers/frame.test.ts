/** Lane UX-S6b: the viewer as rows (`frame.ts`), over the renderers of the tasks. */

import { describe, expect, test } from "bun:test";
import { rowText } from "../../../r4-console-core/src/render/index";
import { LOADING, VIEWER_KEYS, viewerFooterKeys, viewerFrame } from "../../src/shell2/viewers/frame";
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
  // Lane ux (2026-12-04): three keys of the vocabulary, by what is on screen.
  expect(VIEWER_KEYS).toEqual(["pgup pgdn scroll", "f5 reload", "esc close"]);
  expect(viewerFooterKeys(viewer(LOG, { phase: "loading" }))).toEqual(["end follow", "f5 reload", "esc close"]);
  expect(viewerFooterKeys(viewer(LOG, { phase: "error", message: "boom" }))).toEqual(["f5 retry", "esc close"]);
});

test("loading and failed reads are one line under the head; the error is cleaned", () => {
  const loading = texts(viewer(LOG, { phase: "loading" }), 60, 3);
  expect(loading[0]).toMatch(/^│ ▤ job 468124 +log · loading$/u);
  expect(loading[0]).toHaveLength(60);
  expect(loading.slice(1)).toEqual([`│⠋ ${LOADING}`, "│"]);
  const failed = texts(viewer(LOG, { phase: "error", message: "boom\x1b[31m\x1b]52;c;eA==\x07" }), 60, 2);
  expect(failed[1]).toBe("│✗ failed: boom · f5 retry");
  // A narrow column gives the row to the reason: the footer names the key.
  expect(texts(viewer(LOG, { phase: "error", message: "the job log is not there" }), 36, 2)[1]).toBe("│✗ failed: the job log is not there");
  expect(failed.join("")).not.toContain("\x1b");
});

test("a long failure reason wraps under the mark instead of being cut (shell2 parity P16, 2026-12-04)", () => {
  const why = "workflow.not_found: execution fxwf-run-9999 not found in project fx";
  const rows = texts(viewer(LOG, { phase: "error", message: why }), 40, 5);
  expect(rows[1]).toStartWith("│✗ failed: workflow.not_found:");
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
