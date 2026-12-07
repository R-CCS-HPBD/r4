/** Lane UX-S6b, task ux-s6b-08: targets, reads and replies. */

import { describe, expect, test } from "bun:test";
import type { Artifact, Task } from "../../../r4-console-core/src/view/index";
import { artifactTarget, errorText, loadPlan, packagePlan, replyContent, taskTarget } from "../../src/shell2/viewers/targets";
import { LOG_TAIL_LINES, VIEW_TIMEOUT_MS, type ViewerTarget } from "../../src/shell2/viewers/types";

function artifact(kind: string, ref: string, extra: Partial<Artifact> = {}): Artifact {
  return { id: `a:${ref}`, sessionId: "s1", kind, title: ref, ref, ...extra };
}

function task(fields: Partial<Task> & Pick<Task, "id" | "kind">): Task {
  return { sessionId: "s1", title: "", state: "running", steerable: false, ...fields } as Task;
}

const base = (ref: string) => ({ sid: "s1", title: ref, artifactId: `a:${ref}` });

describe("artifactTarget", () => {
  test("each kind has its viewer", () => {
    expect(artifactTarget(artifact("file", "fit_out/report.md"))).toEqual({ kind: "file", path: "fit_out/report.md", ...base("fit_out/report.md") });
    expect(artifactTarget(artifact("table", "t.csv"))).toEqual({ kind: "file", path: "t.csv", ...base("t.csv") });
    expect(artifactTarget(artifact("diff", "src/a.py"))).toEqual({ kind: "diff", path: "src/a.py", ...base("src/a.py") });
    expect(artifactTarget(artifact("dag", "run-1"))).toEqual({ kind: "dag", executionId: "run-1", ...base("run-1") });
    expect(artifactTarget(artifact("log", "468124"))).toEqual({ kind: "log", jobId: "468124", ...base("468124") });
    expect(artifactTarget(artifact("terminal", "blk-3"))).toEqual({ kind: "terminal", blockId: "blk-3", ...base("blk-3") });
    expect(artifactTarget(artifact("citation", "S1"))).toEqual({ kind: "citation", citeSid: "S1", ...base("S1") });
  });

  test("the title falls back to the ref; the producing Task is carried", () => {
    const made = artifactTarget(artifact("file", "x.txt", { title: "", producedBy: { turnId: "t1", taskId: "role:writer" } }));
    expect(made).toEqual({ kind: "file", path: "x.txt", sid: "s1", title: "x.txt", artifactId: "a:x.txt", taskId: "role:writer" });
    expect(Object.hasOwn(artifactTarget(artifact("file", "y.txt", { producedBy: { turnId: "t1" } })), "taskId")).toBe(false);
  });

  test("a figure, an unknown kind and an empty ref are refused", () => {
    expect(artifactTarget(artifact("figure", "fit.png"))).toEqual({ refused: "a figure is not drawn in the terminal: fit.png" });
    expect(artifactTarget(artifact("hologram", "h"))).toEqual({ refused: "no viewer for a hologram" });
    expect(artifactTarget(artifact("constructor", "c"))).toEqual({ refused: "no viewer for a constructor" });
    expect(artifactTarget(artifact("toString", "c"))).toEqual({ refused: "no viewer for a toString" });
    expect(artifactTarget(artifact("file", "  "))).toEqual({ refused: "the artifact names nothing to show" });
  });
});

describe("taskTarget", () => {
  test("dag of a run, and of a step through its run", () => {
    const run = task({ id: "workflow:run-1", kind: "workflow", title: "fx-pipeline" });
    expect(taskTarget(run, "dag")).toEqual({ kind: "dag", executionId: "run-1", sid: "s1", taskId: "workflow:run-1", title: "fx-pipeline" });
    const ext = task({ id: "workflow:x", kind: "workflow", external: { runId: "run-9" } });
    expect(taskTarget(ext, "dag")).toEqual({ kind: "dag", executionId: "run-9", sid: "s1", taskId: "workflow:x", title: "workflow x" });
    const step = task({ id: "step:run-1:train", kind: "step", title: "train", parentId: "workflow:run-1" });
    expect(taskTarget(step, "dag")).toMatchObject({ kind: "dag", executionId: "run-1", title: "train" });
    const stepExt = task({ id: "step:r:t", kind: "step", external: { runId: "run-7" }, parentId: "workflow:other" });
    expect(taskTarget(stepExt, "dag")).toMatchObject({ kind: "dag", executionId: "run-7" });
    expect(taskTarget(task({ id: "step:r:t", kind: "step" }), "dag")).toBeUndefined();
  });

  test("logs of a durable job, and of a step that carries one, read the job (J2, 2026-12-04)", () => {
    expect(taskTarget(task({ id: "job:468124", kind: "job" }), "logs")).toEqual({ kind: "job", jobId: "468124", sid: "s1", taskId: "job:468124", title: "job 468124" });
    expect(taskTarget(task({ id: "job:x", kind: "job", external: { jobId: "77" } }), "logs")).toMatchObject({ jobId: "77" });
    expect(taskTarget(task({ id: "step:r:t", kind: "step", external: { jobId: "88" } }), "logs")).toMatchObject({ kind: "job", jobId: "88" });
    expect(taskTarget(task({ id: "step:r:t", kind: "step" }), "logs")).toBeUndefined();
  });

  test("anything else has no viewer", () => {
    expect(taskTarget(task({ id: "workflow:r", kind: "workflow" }), "traces")).toBeUndefined();
    expect(taskTarget(task({ id: "role:x", kind: "role" }), "logs")).toBeUndefined();
    expect(taskTarget(task({ id: "teamup:t", kind: "teamup" }), "dag")).toBeUndefined();
    expect(taskTarget(task({ id: "job:", kind: "job" }), "logs")).toBeUndefined();
  });
});

describe("loadPlan and packagePlan", () => {
  const t = { sid: "s1", title: "x" };
  test("one read per kind", () => {
    expect(loadPlan({ ...t, kind: "file", path: "a.txt" })).toEqual({ kind: "file", path: "a.txt" });
    expect(loadPlan({ ...t, kind: "terminal", blockId: "b1" })).toEqual({ kind: "block", blockId: "b1" });
    expect(loadPlan({ ...t, kind: "diff", path: "a.py" })).toEqual({ kind: "rpc", method: "get_session_changes", params: {}, timeoutMs: VIEW_TIMEOUT_MS });
    expect(loadPlan({ ...t, kind: "dag", executionId: "r1" })).toEqual({ kind: "rpc", method: "workflow.detail", params: { execution_id: "r1" }, timeoutMs: VIEW_TIMEOUT_MS });
    expect(loadPlan({ ...t, kind: "log", jobId: "7" })).toEqual({ kind: "rpc", method: "get_job_log", params: { job_id: "7", tail_lines: LOG_TAIL_LINES }, timeoutMs: VIEW_TIMEOUT_MS });
    expect(loadPlan({ ...t, kind: "citation", citeSid: "S2" })).toEqual({ kind: "rpc", method: "citation.open", params: { sid: "S2" }, timeoutMs: VIEW_TIMEOUT_MS });
  });

  test("the definition is read when the record names its workflow", () => {
    expect(packagePlan({ execution: { workflow_name: "fx" } })).toEqual({ kind: "rpc", method: "workflow.package", params: { workflow_name: "fx" }, timeoutMs: VIEW_TIMEOUT_MS });
    for (const reply of [undefined, null, {}, { execution: {} }, { execution: { workflow_name: "" } }, { execution: { workflow_name: 3 } }]) {
      expect(packagePlan(reply)).toBeUndefined();
    }
  });
});

describe("replyContent", () => {
  const log: ViewerTarget = { kind: "log", sid: "s1", title: "j", jobId: "7" };
  const cite: ViewerTarget = { kind: "citation", sid: "s1", title: "c", citeSid: "S1" };
  const diff: ViewerTarget = { kind: "diff", sid: "s1", title: "d", path: "a.py" };

  test("a job log", () => {
    expect(replyContent(log, { log: "line\n", job_id: "7" })).toEqual({ kind: "text", text: "line\n" });
    expect(replyContent(log, { log: 3 })).toEqual({ error: "the job log is not readable" });
    expect(replyContent(log, null)).toEqual({ error: "the job log is not readable" });
  });

  test("a citation", () => {
    const reply = { sid: "S1", title: "T", artifact_id: "a9", source_id: "src", text: "body", window: 1, chunks: [1, "2", 3, Number.NaN] };
    expect(replyContent(cite, reply)).toEqual({ kind: "citation", citation: { title: "T", sourceId: "src", artifactId: "a9", text: "body", chunks: [1, 3] } });
    expect(replyContent(cite, { ...reply, artifact_id: null, chunks: "x" })).toEqual({
      kind: "citation",
      citation: { title: "T", sourceId: "src", artifactId: "", text: "body", chunks: [] },
    });
    expect(replyContent(cite, { title: "T", text: "body" })).toEqual({ error: "the citation is not readable" });
  });

  test("a diff: the last change of the path", () => {
    const changes = [
      { path: "a.py", diff_text: "first" },
      { path: "b.py", diff_text: "other" },
      "junk",
      { path: "a.py", diff_text: "second" },
      { path: "a.py", diff_text: 5 },
    ];
    expect(replyContent(diff, { changes })).toEqual({ kind: "diff", path: "a.py", diffText: "second" });
    expect(replyContent(diff, { changes: [{ path: "b.py", diff_text: "x" }] })).toEqual({ error: "no change recorded for a.py" });
    expect(replyContent(diff, { changes: {} })).toEqual({ error: "the session changes are not readable" });
  });

  test("kinds not read through one RPC", () => {
    expect(replyContent({ kind: "dag", sid: "s1", title: "r", executionId: "r" }, {})).toEqual({ error: "dag is not read through one RPC" });
    expect(replyContent({ kind: "file", sid: "s1", title: "f", path: "f" }, {})).toEqual({ error: "file is not read through one RPC" });
  });
});

describe("errorText", () => {
  test("the first line of the message, trimmed", () => {
    expect(errorText(new Error("workflow.not_found: execution nope-42 not found\ntrace"))).toBe("workflow.not_found: execution nope-42 not found");
    expect(errorText("  plain  ")).toBe("plain");
    expect(errorText(new Error(""))).toBe("the read failed");
    expect(errorText(undefined)).toBe("undefined");
  });
});
