/** A run's traces, log and results (lane runs, 2026-12-24; audit WJ-01,
 * WJ-02, WJ-03): `render-traces.ts`, `render-runlog.ts`, `render-results.ts`,
 * `targets-run.ts`, the results verbs of `run-verbs.ts`, `wrapParts`. */

import { describe, expect, test } from "bun:test";
import { type Line, SEP, rowText, span, spansWidth } from "../../../r4-console-core/src/render/index";
import { LEGACY_NOTE, NO_OUTPUTS, OUTPUTS_SHOWN_MAX, downloadedText, resultsLines, resultsView, withDownload } from "../../src/shell2/viewers/render-results";
import { NO_RUN_LOG, RUN_LOG_TAIL, runLogText } from "../../src/shell2/viewers/render-runlog";
import { NO_TRACES_FOR, TRACES_SHOWN_MAX, tracesLines, tracesLive, tracesView } from "../../src/shell2/viewers/render-traces";
import { SAVE_LABEL_MAX, resultsDestination } from "../../src/shell2/viewers/run-verbs";
import { isRunTarget, runLoadPlan, runOfTask, runReplyContent, runTaskShape, tracesOf } from "../../src/shell2/viewers/targets-run";
import { type LoadPlan, VIEW_TIMEOUT_MS } from "../../src/shell2/viewers/types";
import { wrapParts } from "../../src/shell2/viewers/wrap";

const texts = (lines: readonly Line[]): string[] => lines.map(rowText);
const widest = (lines: readonly Line[]): number => Math.max(0, ...lines.map((line) => spansWidth(line.spans)));

const TRACES = {
  count: 3,
  traces: [
    { step_name: "prep", step_type: "tool", status: "succeeded", duration_ms: 12_400, tool_calls: [{}, {}], artifact_refs: [{}], job_id: "fx-job-1", attempt_id: "fx-a-1", trace_id: "fx-tr-1" },
    { step_name: "fit", step_type: "llm", status: "running", progress: 0.4, model_ref: { model: "fx-model" }, retrieval_refs: [{}, {}, {}] },
    { step_name: "report", status: "failed", started_at: "2026-11-24T00:00:00Z", finished_at: "2026-11-24T00:00:03Z", error: "exit 2:\n  no such file" },
    "junk",
  ],
};

describe("tracesView (WJ-01)", () => {
  test("every field is read off the wire; a row that is not a record is dropped", () => {
    const view = tracesView(TRACES, "run fx-1");
    expect(view?.of).toBe("run fx-1");
    expect(view?.total).toBe(3);
    expect(view?.rows).toEqual([
      { step: "prep", type: "tool", status: "succeeded", seconds: 12, tools: 2, artifacts: 1, retrievals: 0, model: "", jobId: "fx-job-1", attempt: "fx-a-1", traceId: "fx-tr-1", error: "" },
      { step: "fit", type: "llm", status: "running", percent: 40, tools: 0, artifacts: 0, retrievals: 3, model: "fx-model", jobId: "", attempt: "", traceId: "", error: "" },
      { step: "report", type: "", status: "failed", seconds: 3, tools: 0, artifacts: 0, retrievals: 0, model: "", jobId: "", attempt: "", traceId: "", error: "exit 2:\n  no such file" },
    ]);
  });

  test("a step's view keeps that step's rows and counts them, not the run's", () => {
    const view = tracesView(TRACES, "step fit", "fit");
    expect(view?.rows.map((row) => row.step)).toEqual(["fit"]);
    expect(view?.total).toBe(1);
    expect(tracesView(TRACES, "step none", "none")).toMatchObject({ rows: [], total: 0 });
  });

  test("a reply that is not a traces reply is null; the server's larger count is the total; rows are capped", () => {
    expect(tracesView(null, "run x")).toBeNull();
    expect(tracesView({ traces: "no" }, "run x")).toBeNull();
    expect(tracesView([], "run x")).toBeNull();
    const many = { count: 900, traces: Array.from({ length: TRACES_SHOWN_MAX + 5 }, (_, index) => ({ step_name: `s${index}`, status: "succeeded" })) };
    const view = tracesView(many, "run x");
    expect(view?.rows).toHaveLength(TRACES_SHOWN_MAX);
    expect(view?.total).toBe(900);
    // A progress of 0 or 1, a negative duration, an end before a start say nothing.
    const odd = tracesView({ traces: [{ step_name: "a", status: "running", progress: 1, duration_ms: -5, started_at: "2026-11-24T00:00:03Z", finished_at: "2026-11-24T00:00:00Z" }] }, "run x");
    expect(odd?.rows[0]).not.toHaveProperty("percent");
    expect(odd?.rows[0]).not.toHaveProperty("seconds");
  });

  test("the traces are live while a row has not ended", () => {
    expect(tracesLive(tracesView(TRACES, "run x")!)).toBe(true);
    expect(tracesLive(tracesView({ traces: [{ step_name: "a", status: "succeeded" }, { step_name: "b", status: "failed" }] }, "run x")!)).toBe(false);
    // A row without a status is not a reason to poll for ever.
    expect(tracesLive(tracesView({ traces: [{ step_name: "a" }] }, "run x")!)).toBe(false);
    expect(tracesLive(tracesView({ traces: [] }, "run x")!)).toBe(false);
  });
});

describe("tracesLines (WJ-01)", () => {
  const view = tracesView(TRACES, "run fx-1")!;

  test("narrow: the summary, then per row its step, its numbers, what it refers to and its error, each on its own rows", () => {
    expect(texts(tracesLines(view, 60, { ascii: true }))).toEqual([
      `3 trace rows of run fx-1${SEP}+ 1 * 1 x 1`,
      "",
      "+ prep (tool)",
      `    succeeded${SEP}12s${SEP}2 tool calls${SEP}1 artifact`,
      `    job fx-job-1${SEP}attempt fx-a-1${SEP}trace fx-tr-1`,
      "* fit (llm)",
      `    running${SEP}40%${SEP}3 retrievals`,
      "    model fx-model",
      "x report",
      `    failed${SEP}3s`,
      "    exit 2: no such file",
    ]);
  });

  test("wide: the numbers stand beside the step, in one column", () => {
    const lines = texts(tracesLines(view, 120, { ascii: true }));
    expect(lines[2]).toBe(`+ prep (tool)  succeeded${SEP}12s${SEP}2 tool calls${SEP}1 artifact`);
    expect(lines[4]).toBe(`* fit (llm)    running${SEP}40%${SEP}3 retrievals`);
    expect(lines[6]).toBe(`x report       failed${SEP}3s`);
    expect(lines[7]).toBe("               exit 2: no such file");
  });

  test("no row is wider than the column at any width, and nothing is cut", () => {
    for (const width of [20, 38, 60, 100, 180]) {
      const lines = tracesLines(view, width);
      expect(widest(lines)).toBeLessThanOrEqual(width);
      expect(texts(lines).join(" ")).not.toContain("…");
      expect(texts(lines).join(" ").replace(/\s+/gu, " ")).toContain("no such file");
    }
  });

  test("a view without rows says what it has none for; the hidden rows are counted", () => {
    expect(texts(tracesLines({ of: "step fit", rows: [], total: 0 }, 60))).toEqual([`${NO_TRACES_FOR} step fit`]);
    const capped = { of: "run x", rows: view.rows, total: 900 };
    expect(texts(tracesLines(capped, 100, { ascii: true }))[0]).toBe(`900 trace rows of run x${SEP}+ 1 * 1 x 1${SEP}3 shown`);
  });
});

describe("runLogText (WJ-02)", () => {
  test("lines as strings or records; the server's notice when it has no line; null when it is not a log", () => {
    expect(runLogText({ lines: ["a", { text: "b" }, 3, { text: 4 }] })).toBe("a\nb");
    expect(runLogText({ lines: [], empty: true, notice: " the run has not started " })).toBe("the run has not started");
    expect(runLogText({ lines: ["a"], empty: true, notice: "log tail only" })).toBe("a\n\nlog tail only");
    expect(runLogText({ lines: [] })).toBe(NO_RUN_LOG);
    expect(runLogText({ text: "a" })).toBeNull();
    expect(runLogText(null)).toBeNull();
  });
});

const MANIFEST = {
  execution_id: "fx-run-1",
  schema_version: "1",
  status: "succeeded",
  outputs_total: 3,
  checksums: { "runs/fx-run-1/metrics.json": "sha256:00112233445566778899aabb" },
  outputs: [
    { bucket: "fx-bucket", key: "runs/fx-run-1/report.md", step: "report", role: "report", media_type: "text/markdown", size_bytes: 2150, checksum: { algorithm: "sha256", value: "abcdef0123456789abcdef" }, verification_state: "verified" },
    { bucket: "fx-bucket", key: "runs/fx-run-1/metrics.json", partial: true },
    "junk",
  ],
};

describe("resultsView and resultsLines (WJ-03)", () => {
  test("the native manifest: each output's place, facts in the manifest's words, the total of every page", () => {
    const view = resultsView("asked", MANIFEST)!;
    expect(view).toMatchObject({ executionId: "fx-run-1", native: true, total: 3, error: "" });
    expect(view.outputs).toEqual([
      { name: "fx-bucket/runs/fx-run-1/report.md", key: "runs/fx-run-1/report.md", facts: ["step report", "role report", "text/markdown", "2.1 KB", "sha256 abcdef012345", "verified"] },
      { name: "fx-bucket/runs/fx-run-1/metrics.json", key: "runs/fx-run-1/metrics.json", facts: ["partial", "sha256 001122334455"] },
    ]);
    // The run is named in the head row: no `execution` fact repeats it.
    expect(view.facts.map((fact) => fact.label)).not.toContain("execution");
    expect(view).not.toHaveProperty("downloaded");
    const lines = texts(resultsLines(view, 100));
    expect(lines[0]).toBe(`results of fx-run-1${SEP}3 outputs`);
    expect(lines).toContain("outputs (3)");
    expect(lines).toContain("  fx-bucket/runs/fx-run-1/report.md");
    expect(lines).toContain(`    step report${SEP}role report${SEP}text/markdown${SEP}2.1 KB${SEP}sha256 abcdef012345${SEP}verified`);
    expect(lines).toContain("  +1 more, not shown");
  });

  test("the facts are of the run: no format version, `partial` in words (2026-12-25)", () => {
    const shown = (partial: boolean): string[] => texts(resultsLines(resultsView("r", { ...MANIFEST, partial })!, 100));
    expect(shown(true).join("\n")).not.toContain("manifest schema");
    expect(shown(true)).toContain("  complete  no: the run has not succeeded, so files may be missing");
    expect(shown(false).join("\n")).not.toMatch(/partial +false|complete/u);
  });

  test("a reply without files says so and offers nothing to save; a manifest without outputs says so", () => {
    const legacy = resultsView("fx-run-2", { status: "succeeded", results: { answer: 42 } })!;
    expect(legacy).toMatchObject({ executionId: "fx-run-2", native: false, outputs: [], total: 0 });
    expect(texts(resultsLines(legacy, 120))).toContain(LEGACY_NOTE);
    expect(texts(resultsLines(legacy, 120))[0]).toBe("results of fx-run-2");
    const empty = resultsView("fx-run-3", { schema_version: "1", outputs: [] })!;
    expect(empty.native).toBe(true);
    expect(texts(resultsLines(empty, 80))).toEqual(expect.arrayContaining(["outputs (0)", `  ${NO_OUTPUTS}`]));
    expect(resultsView("x", "nope")).toBeNull();
    expect(resultsView("x", [1])).toBeNull();
  });

  test("the run's error is said once, in the failed style, under the head", () => {
    const view = resultsView("fx-run-4", { schema_version: "1", outputs: [], error: "step fit:\n exit 2" })!;
    const lines = resultsLines(view, 80);
    expect(rowText(lines[1]!)).toBe("step fit: exit 2");
    expect(lines[1]?.spans[0]?.style).toBe("failed");
    expect(texts(lines).filter((line) => line.includes("exit 2"))).toHaveLength(1);
  });

  test("more outputs than are drawn are counted", () => {
    const outputs = Array.from({ length: OUTPUTS_SHOWN_MAX + 4 }, (_, index) => ({ bucket: "fx-bucket", key: `o/${index}` }));
    const view = resultsView("fx-run-5", { schema_version: "1", outputs })!;
    expect(view.outputs).toHaveLength(OUTPUTS_SHOWN_MAX);
    expect(view.total).toBe(OUTPUTS_SHOWN_MAX + 4);
    expect(texts(resultsLines(view, 80)).at(-1)).toBe("  +4 more, not shown");
  });

  test("a save folds the files written and where into the view; the outputs stay", () => {
    const before = resultsView("fx-run-1", MANIFEST)!;
    const after = withDownload(before, { ...MANIFEST, downloaded_files: ["/fx/ws/results/fx-run-1/report.md", "", 7, "/fx/ws/results/fx-run-1/metrics.json"] }, "results/fx-run-1");
    expect(after.outputs).toBe(before.outputs);
    expect(after.downloaded).toEqual(["/fx/ws/results/fx-run-1/report.md", "/fx/ws/results/fx-run-1/metrics.json"]);
    const lines = texts(resultsLines(after, 100));
    expect(lines.slice(-3)).toEqual(["saved to results/fx-run-1 (2 files)", "  /fx/ws/results/fx-run-1/report.md", "  /fx/ws/results/fx-run-1/metrics.json"]);
    expect(downloadedText({ downloaded_files: ["/a"] }, "results/x")).toBe("saved 1 file to results/x");
    expect(downloadedText({ downloaded_files: [] }, "results/x")).toBe("saved 0 files to results/x");
    // A server that does not download says so instead of claiming a save.
    expect(downloadedText({ outputs: [] }, "results/x")).toBe("the server has no files to save for this run (results/x is unchanged)");
  });

  test("no row is wider than the column; a long key wraps, it is not cut", () => {
    const long = { schema_version: "1", outputs: [{ bucket: "fx-bucket", key: `runs/${"deep/".repeat(30)}report.md`, media_type: "text/markdown" }] };
    for (const width of [24, 38, 80, 120]) {
      const lines = resultsLines(withDownload(resultsView("fx-run-6", long)!, { downloaded_files: [`/fx/${"deep/".repeat(30)}report.md`] }, "results/fx-run-6"), width);
      expect(widest(lines)).toBeLessThanOrEqual(width);
      expect(texts(lines).join("")).not.toContain("…");
    }
  });
});

describe("resultsDestination (WJ-03)", () => {
  test("the folder is the run's whole id: two runs that start alike do not share one", () => {
    expect(resultsDestination("fxwf-run-0001")).toBe("results/fxwf-run-0001");
    const a = resultsDestination("3f2c9a10-0000-4000-8000-00000000000a");
    const b = resultsDestination("3f2c9a10-0000-4000-8000-00000000000b");
    expect(a).toBe("results/3f2c9a10-0000-4000-8000-00000000000a");
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThan(SAVE_LABEL_MAX - "save to ".length);
  });

  test("an id off the wire cannot name a path outside the folder", () => {
    expect(resultsDestination("../../etc/passwd")).toBe("results/__.._etc_passwd");
    expect(resultsDestination("..")).toBe("results/_");
    expect(resultsDestination("a b/c\\d")).toBe("results/a_b_c_d");
    expect(resultsDestination("")).toBe("results/run");
    for (const id of ["../x", "/abs", "..", ".hidden", "a/../../b"]) {
      const folder = resultsDestination(id).slice("results/".length);
      expect(folder).not.toContain("/");
      expect(folder.startsWith(".")).toBe(false);
    }
  });
});

describe("run targets (WJ-01, WJ-02, WJ-03)", () => {
  const run = { id: "workflow:fx-1", kind: "workflow" as const, title: "fit@1.0", external: { runId: "fx-1" } };
  const step = { id: "step:fx-1:train:a", kind: "step" as const, title: "train:a", parentId: "workflow:fx-1" };

  test("the run a Task belongs to, and the step's name (which may hold a colon)", () => {
    expect(runOfTask(run)).toEqual({ runId: "fx-1" });
    expect(runOfTask({ ...run, external: undefined })).toEqual({ runId: "fx-1" });
    expect(runOfTask(step)).toEqual({ runId: "fx-1", step: "train:a" });
    // An id that does not follow the scheme: the row's title is the step.
    expect(runOfTask({ id: "step:odd", kind: "step", title: "train", parentId: "workflow:fx-1" })).toEqual({ runId: "fx-1", step: "train" });
    expect(runOfTask({ id: "step:odd", kind: "step", title: "", parentId: "workflow:fx-1" })).toEqual({ runId: "fx-1" });
    // A step without a run, and any other Task, have none.
    expect(runOfTask({ id: "step:x:y", kind: "step", title: "y", parentId: "loop:l1" })).toBeUndefined();
    expect(runOfTask({ id: "job:9", kind: "job", title: "9" })).toBeUndefined();
    expect(runOfTask({ id: "workflow:", kind: "workflow", title: "" })).toBeUndefined();
  });

  test("the viewer each verb opens", () => {
    expect(runTaskShape(run, "traces")).toEqual({ kind: "traces", scope: "execution", id: "fx-1" });
    expect(runTaskShape(step, "traces")).toEqual({ kind: "traces", scope: "execution", id: "fx-1", step: "train:a" });
    expect(runTaskShape(run, "logs")).toEqual({ kind: "runlog", executionId: "fx-1" });
    expect(runTaskShape(step, "logs")).toEqual({ kind: "runlog", executionId: "fx-1", step: "train:a" });
    expect(runTaskShape(step, "results")).toEqual({ kind: "results", executionId: "fx-1" });
    expect(runTaskShape(run, "stop")).toBeUndefined();
    expect(runTaskShape(run, "constructor")).toBeUndefined();
    expect(runTaskShape({ id: "job:9", kind: "job", title: "9" }, "traces")).toBeUndefined();
  });

  test("one read per target, with the bridge's parameter names", () => {
    const base = { sid: "s1", title: "t" };
    const rpc = (method: string, params: Record<string, string | number | boolean>): LoadPlan => ({ kind: "rpc", method, params, timeoutMs: VIEW_TIMEOUT_MS });
    expect(runLoadPlan({ ...base, kind: "traces", scope: "execution", id: "fx-1", step: "fit" })).toEqual(rpc("traces.execution", { execution_id: "fx-1" }));
    expect(runLoadPlan({ ...base, kind: "traces", scope: "job", id: "9" })).toEqual(rpc("traces.job", { job_id: "9" }));
    expect(runLoadPlan({ ...base, kind: "runlog", executionId: "fx-1" })).toEqual(rpc("workflow.logs", { execution_id: "fx-1", tail: RUN_LOG_TAIL }));
    expect(runLoadPlan({ ...base, kind: "runlog", executionId: "fx-1", step: "fit" })).toEqual(rpc("workflow.logs", { execution_id: "fx-1", tail: RUN_LOG_TAIL, step: "fit" }));
    // `native: true` is a real boolean: the bridge reads it with bool().
    expect(runLoadPlan({ ...base, kind: "results", executionId: "fx-1" })).toEqual(rpc("workflow.results", { execution_id: "fx-1", native: true }));
  });

  test("the reply becomes content, or an error in plain words", () => {
    const base = { sid: "s1", title: "t" };
    expect(tracesOf({ ...base, kind: "traces", scope: "job", id: "9" })).toBe("job 9");
    expect(tracesOf({ ...base, kind: "traces", scope: "execution", id: "fx-1", step: "fit" })).toBe("step fit");
    expect(runReplyContent({ ...base, kind: "traces", scope: "execution", id: "fx-1", step: "fit" }, TRACES)).toMatchObject({ kind: "traces", traces: { of: "step fit", total: 1 } });
    expect(runReplyContent({ ...base, kind: "traces", scope: "execution", id: "fx-1" }, {})).toEqual({ error: "the traces are not readable" });
    expect(runReplyContent({ ...base, kind: "runlog", executionId: "fx-1" }, { lines: ["a"] })).toEqual({ kind: "text", text: "a" });
    expect(runReplyContent({ ...base, kind: "runlog", executionId: "fx-1" }, 3)).toEqual({ error: "the run's log is not readable" });
    expect(runReplyContent({ ...base, kind: "results", executionId: "fx-1" }, MANIFEST)).toMatchObject({ kind: "results", results: { native: true, total: 3 } });
    expect(runReplyContent({ ...base, kind: "results", executionId: "fx-1" }, null)).toEqual({ error: "the run's results are not readable" });
    expect(["traces", "runlog", "results"].every((kind) => isRunTarget({ kind }))).toBe(true);
    expect(["dag", "job", "log", "file"].some((kind) => isRunTarget({ kind }))).toBe(false);
  });
});

describe("wrapParts", () => {
  const sep = span(SEP, "dim");
  const parts = (...words: string[]) => words.map((word) => [span(word)]);

  test("a row breaks between two parts, never inside one", () => {
    expect(texts(wrapParts(parts("graph", "5 steps", "v 2 * 1 o 2"), 80, sep))).toEqual([`graph${SEP}5 steps${SEP}v 2 * 1 o 2`]);
    expect(texts(wrapParts(parts("graph", "5 steps", "v 2 * 1 o 2"), 18, sep))).toEqual([`graph${SEP}5 steps`, "  v 2 * 1 o 2"]);
    expect(texts(wrapParts(parts("graph", "5 steps", "v 2 * 1 o 2"), 18, sep, 0))).toEqual([`graph${SEP}5 steps`, "v 2 * 1 o 2"]);
  });

  test("empty parts are left out; no part is one empty row; a part wider than a row wraps at its words", () => {
    expect(texts(wrapParts([[span("a")], [], [span("")], [span("b")]], 40, sep))).toEqual([`a${SEP}b`]);
    expect(wrapParts([], 40, sep)).toEqual([{ spans: [] }]);
    const lines = wrapParts(parts("a", "one two three four five six"), 12, sep);
    expect(widest(lines)).toBeLessThanOrEqual(12);
    expect(texts(lines).join(" ").replace(/\s+/gu, " ")).toContain("one two three four five six");
  });

  test("no row is wider than the column; a part that fits the first row is not broken for the hang of the later ones", () => {
    // (Below 10 columns the core's prose wrapper does not break a word: not this function's.)
    for (const width of [10, 12, 17, 40]) expect(widest(wrapParts(parts("name@1.2.0", "running", "3m12s", "fx-run-1"), width, sep))).toBeLessThanOrEqual(width);
    expect(texts(wrapParts(parts("name@1.2.0", "running"), 10, sep))).toEqual(["name@1.2.0", "  running"]);
  });
});
