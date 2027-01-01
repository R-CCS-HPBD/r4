/** The verbs of a run's viewers (lane runs, 2026-12-24; audit WJ-04, WJ-10,
 * WJ-03): what `.` offers on a run's graph, a job, traces, a run's log and
 * results (`src/shell2/viewers/run-verbs.ts`). */

import { describe, expect, test } from "bun:test";
import { resultsView, withDownload } from "../../src/shell2/viewers/render-results";
import { CONFIRM_MAX, DOWNLOAD_TIMEOUT_MS, OPEN_FILES_MAX, RUN_KIND_VERBS, SAVE_LABEL_MAX, VERB_TIMEOUT_MS } from "../../src/shell2/viewers/run-verbs";
import type { DagModel, JobView, ViewerContent, ViewerState, ViewerTarget } from "../../src/shell2/viewers/types";
import type { ViewerVerb } from "../../src/shell2/viewers/verbs";

const BASE = { sid: "s1", title: "run fx-1" };
const RUN: ViewerTarget = { ...BASE, kind: "dag", executionId: "fx-1", taskId: "workflow:fx-1" };

function state(target: ViewerTarget, content?: ViewerContent): ViewerState {
  return { target, load: content === undefined ? { phase: "loading" } : { phase: "ready", content }, scroll: 0, follow: false };
}

function model(over: Partial<DagModel> = {}): DagModel {
  return { runId: "fx-1", workflow: "fit", status: "running", steps: [], linear: true, topology: "record", ...over };
}

function verbs(target: ViewerTarget, content?: ViewerContent): ViewerVerb[] {
  return RUN_KIND_VERBS[target.kind]?.(state(target, content)) ?? [];
}

const ids = (list: readonly ViewerVerb[]): string[] => list.map((verb) => verb.id);
const labels = (list: readonly ViewerVerb[]): string[] => list.map((verb) => verb.label);
const pick = (list: readonly ViewerVerb[], id: string): ViewerVerb | undefined => list.find((verb) => verb.id === id);

describe("a run's graph (WJ-10)", () => {
  test("a live run: logs, traces, results, the definition of the version that ran, its job, stop, copy", () => {
    const list = verbs(RUN, { kind: "dag", model: model({ label: "fit@1.2.0", facts: { jobId: "fx-job-1" } }) });
    expect(labels(list)).toEqual(["logs", "traces", "results", "definition", "job", "stop", "copy run id"]);
    expect(pick(list, "logs")?.run).toEqual({ kind: "open", target: { ...BASE, taskId: "workflow:fx-1", kind: "runlog", executionId: "fx-1" } });
    expect(pick(list, "traces")?.run).toEqual({ kind: "open", target: { ...BASE, taskId: "workflow:fx-1", kind: "traces", scope: "execution", id: "fx-1" } });
    expect(pick(list, "results")?.run).toEqual({ kind: "open", target: { ...BASE, taskId: "workflow:fx-1", kind: "results", executionId: "fx-1" } });
    expect(pick(list, "definition")?.run).toEqual({ kind: "command", line: "/workflow show fit@1.2.0" });
    expect(pick(list, "job")?.run).toEqual({ kind: "open", target: { sid: "s1", title: "job fx-job-1", kind: "job", jobId: "fx-job-1" } });
  });

  test("stop asks first, and is offered only while the run can still be stopped", () => {
    const stop = pick(verbs(RUN, { kind: "dag", model: model() }), "stop");
    expect(stop?.confirm).toBe("stop this run? it cannot be resumed");
    expect(stop?.run).toMatchObject({ kind: "rpc", method: "workflow.cancel", params: { execution_id: "fx-1" }, reload: true, timeoutMs: VERB_TIMEOUT_MS });
    for (const status of ["succeeded", "failed", "cancelled", ""]) expect(ids(verbs(RUN, { kind: "dag", model: model({ status }) }))).not.toContain("stop");
    // A stop already asked for is not asked for again.
    expect(ids(verbs(RUN, { kind: "dag", model: model({ attention: { kind: "stopping" } }) }))).not.toContain("stop");
    // Before the record is read nothing can be stopped or approved: only what needs the id alone.
    expect(ids(verbs(RUN))).toEqual(["logs", "traces", "results", "copy"]);
  });

  test("a run without a name has no definition verb; one without a version asks for the name", () => {
    expect(ids(verbs(RUN, { kind: "dag", model: model({ workflow: "" }) }))).not.toContain("definition");
    expect(pick(verbs(RUN, { kind: "dag", model: model() }), "definition")?.run).toEqual({ kind: "command", line: "/workflow show fit" });
  });
});

describe("a manual gate (WJ-04)", () => {
  const gated = model({ status: "waiting_approval", attention: { kind: "gate", step: "train" } });

  test("approve and reject come first and name the step; `approved` is a real boolean", () => {
    const list = verbs(RUN, { kind: "dag", model: gated });
    expect(labels(list).slice(0, 2)).toEqual(["approve gate train", "reject gate train"]);
    expect(pick(list, "approve:train")?.run).toEqual({
      kind: "rpc",
      method: "workflow.approve_gate",
      params: { execution_id: "fx-1", step_name: "train", approved: true },
      done: "approved train: the run goes on",
      reload: true,
      timeoutMs: VERB_TIMEOUT_MS,
    });
    expect(pick(list, "reject:train")?.run).toMatchObject({ method: "workflow.approve_gate", params: { execution_id: "fx-1", step_name: "train", approved: false }, done: "rejected train" });
  });

  test("approving does not ask; rejecting ends the run and asks first", () => {
    const list = verbs(RUN, { kind: "dag", model: gated });
    expect(pick(list, "approve:train")?.confirm).toBeUndefined();
    expect(pick(list, "reject:train")?.confirm).toBe("reject the gate? the run fails there");
  });

  test("no gate, no such verb: a failed run and a running one offer neither", () => {
    expect(ids(verbs(RUN, { kind: "dag", model: model() }))).not.toContain("approve:train");
    expect(ids(verbs(RUN, { kind: "dag", model: model({ status: "failed", attention: { kind: "failed", step: "train", error: "exit 2" } }) }))).not.toContain("reject:train");
  });
});

describe("a job (WJ-08, WJ-10)", () => {
  const JOB: ViewerTarget = { sid: "s1", title: "job fx-job-1", kind: "job", jobId: "fx-job-1" };
  const job = (over: Partial<JobView> = {}): ViewerContent => ({ kind: "job", job: { jobId: "fx-job-1", status: "running", type: "step", attempts: [], traces: [], ...over } });

  test("a live job of a run: the run's graph, stop (asks first), copy", () => {
    const list = verbs(JOB, job({ executionId: "fx-1" }));
    expect(labels(list)).toEqual(["graph", "stop", "copy job id"]);
    expect(pick(list, "graph")?.run).toEqual({ kind: "open", target: { sid: "s1", title: "run fx-1", kind: "dag", executionId: "fx-1" } });
    expect(pick(list, "stop")).toMatchObject({ confirm: "stop this job?", run: { kind: "command", line: "/job cancel fx-job-1" } });
  });

  test("a job that ended badly can be retried; one that succeeded, or is not read yet, offers neither", () => {
    for (const status of ["failed", "cancelled"]) expect(pick(verbs(JOB, job({ status })), "retry")?.run).toEqual({ kind: "command", line: "/job retry fx-job-1" });
    expect(ids(verbs(JOB, job({ status: "succeeded" })))).toEqual(["copy"]);
    expect(ids(verbs(JOB))).toEqual(["copy"]);
  });
});

describe("traces and a run's log (WJ-01, WJ-02)", () => {
  test("a run's traces lead back to its graph, its log and its results; a step's traces to that step's log", () => {
    const list = verbs({ ...BASE, kind: "traces", scope: "execution", id: "fx-1", step: "fit" });
    expect(labels(list)).toEqual(["graph", "logs", "results", "copy run id"]);
    expect(pick(list, "logs")?.run).toEqual({ kind: "open", target: { ...BASE, kind: "runlog", executionId: "fx-1", step: "fit" } });
  });

  test("a job's traces lead to the job", () => {
    const list = verbs({ ...BASE, kind: "traces", scope: "job", id: "fx-job-1" });
    expect(labels(list)).toEqual(["job", "copy job id"]);
  });

  test("a step's log leads to that step's traces", () => {
    const list = verbs({ ...BASE, kind: "runlog", executionId: "fx-1", step: "fit" });
    expect(labels(list)).toEqual(["graph", "traces", "results", "copy run id"]);
    expect(pick(list, "traces")?.run).toEqual({ kind: "open", target: { ...BASE, kind: "traces", scope: "execution", id: "fx-1", step: "fit" } });
    expect(pick(verbs({ ...BASE, kind: "runlog", executionId: "fx-1" }), "traces")?.run).toEqual({ kind: "open", target: { ...BASE, kind: "traces", scope: "execution", id: "fx-1" } });
  });
});

describe("results (WJ-03)", () => {
  const RESULTS: ViewerTarget = { ...BASE, kind: "results", executionId: "fx-1" };
  const manifest = { schema_version: "1", outputs: [{ bucket: "fx-bucket", key: "runs/fx-1/report.md" }, { bucket: "fx-bucket", key: "runs/fx-1/plot.png" }] };
  const view = resultsView("fx-1", manifest)!;

  test("a manifest with files can be saved: the download names its folder and waits longer than a read", () => {
    const list = verbs(RESULTS, { kind: "results", results: view });
    expect(labels(list)).toEqual(["save to results/fx-1", "graph", "copy run id"]);
    const run = pick(list, "save")?.run;
    expect(run).toMatchObject({
      kind: "rpc",
      method: "workflow.results",
      params: { execution_id: "fx-1", native: true, destination: "results/fx-1" },
      started: "saving the outputs to results/fx-1…",
      timeoutMs: DOWNLOAD_TIMEOUT_MS,
    });
    if (run?.kind !== "rpc" || typeof run.done !== "function" || run.fold === undefined) throw new Error("the save verb is an rpc with a done text and a fold");
    expect(run.done({ downloaded_files: ["/fx/ws/results/fx-1/report.md"] })).toBe("saved 1 file to results/fx-1");
    // The reply is folded into what is shown: the viewer lists the files without a second read.
    const folded = run.fold({ kind: "results", results: view }, { downloaded_files: ["/fx/ws/results/fx-1/report.md"] });
    expect(folded).toMatchObject({ kind: "results", results: { downloaded: ["/fx/ws/results/fx-1/report.md"], destination: "results/fx-1" } });
    // Another content (the viewer moved on) is left as it is.
    const text: ViewerContent = { kind: "text", text: "x" };
    expect(run.fold(text, {})).toBe(text);
  });

  test("nothing to save: a reply without files, a manifest without outputs, results not read yet", () => {
    expect(ids(verbs(RESULTS, { kind: "results", results: resultsView("fx-1", { status: "succeeded" })! }))).toEqual(["graph", "copy"]);
    expect(ids(verbs(RESULTS, { kind: "results", results: resultsView("fx-1", { schema_version: "1", outputs: [] })! }))).toEqual(["graph", "copy"]);
    expect(ids(verbs(RESULTS))).toEqual(["graph", "copy"]);
  });

  test("after a save the text files it wrote can be opened; a picture cannot, and at most a handful are offered", () => {
    const saved = withDownload(view, { downloaded_files: ["/fx/ws/results/fx-1/report.md", "/fx/ws/results/fx-1/plot.png", "/fx/ws/results/fx-1/log/run.log"] }, "results/fx-1");
    const list = verbs(RESULTS, { kind: "results", results: saved });
    expect(labels(list)).toEqual(["save to results/fx-1", "open report.md", "open run.log", "graph", "copy run id"]);
    expect(pick(list, "open:/fx/ws/results/fx-1/report.md")?.run).toEqual({ kind: "open", target: { sid: "s1", title: "report.md", kind: "file", path: "/fx/ws/results/fx-1/report.md" } });
    const many = withDownload(view, { downloaded_files: Array.from({ length: 20 }, (_, index) => `/fx/ws/results/fx-1/part-${index}.csv`) }, "results/fx-1");
    expect(ids(verbs(RESULTS, { kind: "results", results: many })).filter((id) => id.startsWith("open:"))).toHaveLength(OPEN_FILES_MAX);
  });

  test("a long run id is whole in the request; the menu row stays short", () => {
    const id = "3f2c9a10-0000-4000-8000-00000000000a";
    const save = pick(verbs({ ...BASE, kind: "results", executionId: id }, { kind: "results", results: view }), "save");
    expect(save?.run).toMatchObject({ params: { execution_id: id, destination: `results/${id}` }, started: `saving the outputs to results/${id}…` });
    expect(save?.label).toBe("save the files under results/");
    expect(save!.label.length).toBeLessThanOrEqual(SAVE_LABEL_MAX);
  });
});

describe("questions", () => {
  test("every question fits the menu's title row of the narrowest column, and names no id that could be cut", () => {
    const gated = model({ status: "waiting_approval", attention: { kind: "gate", step: "a-step-with-a-very-long-name-indeed" } });
    const long: ViewerTarget = { ...BASE, kind: "dag", executionId: "3f2c9a10-0000-4000-8000-00000000000a" };
    const job: ViewerTarget = { sid: "s1", title: "job", kind: "job", jobId: "3f2c9a10-0000-4000-8000-00000000000b" };
    const asked = [...verbs(long, { kind: "dag", model: gated }), ...verbs(job, { kind: "job", job: { jobId: "x", status: "running", type: "step", attempts: [], traces: [] } })].flatMap((verb) => (verb.confirm === undefined ? [] : [verb.confirm]));
    expect(asked).toHaveLength(3);
    for (const question of asked) {
      expect(question.length).toBeLessThanOrEqual(CONFIRM_MAX);
      expect(question).not.toContain("3f2c9a10");
    }
  });
});

describe("every kind's verbs", () => {
  test("ids are unique within a menu, and a target of another kind gets none", () => {
    const gated = model({ status: "waiting_approval", label: "fit@1", facts: { jobId: "j" }, attention: { kind: "gate", step: "train" } });
    const list = ids(verbs(RUN, { kind: "dag", model: gated }));
    expect(new Set(list).size).toBe(list.length);
    for (const kind of ["dag", "job", "traces", "runlog", "results"] as const) expect(RUN_KIND_VERBS[kind]?.(state({ sid: "s1", title: "f", kind: "file", path: "a.md" }))).toEqual([]);
  });
});
