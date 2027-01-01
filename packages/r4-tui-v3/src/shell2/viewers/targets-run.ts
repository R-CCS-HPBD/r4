/**
 * The targets of a run's other viewers (lane runs, 2026-12-24): its traces
 * (audit WJ-01), its log (WJ-02) and its results (WJ-03). Pure: a Task verb
 * in, a target shape out; a target in, the one read out; a reply in, the
 * content out. `targets.ts` hands these three kinds on to here.
 *
 * Bridge methods (checked 2026-12-24 against
 * `r4/src/r4/companion/ui/bridge_server.py`):
 * `traces.execution { execution_id }` and `traces.job { job_id }` →
 * `{ traces, count }`; `workflow.logs { execution_id, step?, tail? }` →
 * `{ lines: [{ kind, text }], empty, notice }` (not in the generated types:
 * read field by field); `workflow.results { execution_id, native: true
 * [, destination] }` → the native manifest (with `downloaded_files` after a
 * download), or the legacy result from a server without the manifest route.
 */

import type { Task } from "../../../../r4-console-core/src/view/index";
import { resultsView } from "./render-results";
import { RUN_LOG_TAIL, runLogText } from "./render-runlog";
import { tracesView } from "./render-traces";
import { type LoadPlan, type RunViewerTarget, VIEW_TIMEOUT_MS, type ViewerContent } from "./types";

/** A target without the fields every target carries (`taskTarget` adds them). */
export type RunShape =
  | { kind: "traces"; scope: "execution" | "job"; id: string; step?: string }
  | { kind: "runlog"; executionId: string; step?: string }
  | { kind: "results"; executionId: string };

/** The Task id's part after its first colon. */
function tail(id: string): string {
  const colon = id.indexOf(":");
  return colon < 0 ? id : id.slice(colon + 1);
}

/** The run a workflow Task or a step Task belongs to, and the step's name;
 * undefined for any other Task. A step's id is `step:<run>:<name>` and its
 * parent `workflow:<run>` (`taskIds` of the core's `tasks/project.ts`). */
export function runOfTask(task: Pick<Task, "id" | "kind" | "title" | "parentId" | "external">): { runId: string; step?: string } | undefined {
  if (task.kind === "workflow") {
    const runId = task.external?.runId ?? tail(task.id);
    return runId === "" ? undefined : { runId };
  }
  return task.kind === "step" ? runOfStep(task) : undefined;
}

function runOfStep(task: Pick<Task, "id" | "title" | "parentId" | "external">): { runId: string; step?: string } | undefined {
  const parent = task.parentId?.startsWith("workflow:") ? tail(task.parentId) : "";
  const runId = task.external?.runId ?? parent;
  if (runId === "") return undefined;
  const prefix = `step:${runId}:`;
  const step = task.id.startsWith(prefix) ? task.id.slice(prefix.length) : task.title;
  return step === "" ? { runId } : { runId, step };
}

type ShapeOf = (run: { runId: string; step?: string }) => RunShape;

const withStep = (step: string | undefined): { step?: string } => (step === undefined ? {} : { step });

const RUN_SHAPES: Readonly<Record<string, ShapeOf>> = {
  traces: (run) => ({ kind: "traces", scope: "execution", id: run.runId, ...withStep(run.step) }),
  logs: (run) => ({ kind: "runlog", executionId: run.runId, ...withStep(run.step) }),
  // A step has no results of its own: its run's.
  results: (run) => ({ kind: "results", executionId: run.runId }),
};

/**
 * The viewer a verb of a run's Task opens, or undefined.
 *
 * | Verb | Task | Shape |
 * |---|---|---|
 * | `traces` | a workflow | `{ kind: "traces", scope: "execution", id: <run> }` |
 * | `traces` | a step of a run | the same with `step: <name>` (that step's rows) |
 * | `logs` | a workflow | `{ kind: "runlog", executionId: <run> }` |
 * | `logs` | a step of a run | the same with `step: <name>` |
 * | `results` | a workflow, or a step of one | `{ kind: "results", executionId: <run> }` |
 * | anything else | | `undefined` |
 */
export function runTaskShape(task: Pick<Task, "id" | "kind" | "title" | "parentId" | "external">, verb: string): RunShape | undefined {
  const shape = Object.hasOwn(RUN_SHAPES, verb) ? RUN_SHAPES[verb] : undefined;
  const run = shape === undefined ? undefined : runOfTask(task);
  return shape === undefined || run === undefined ? undefined : shape(run);
}

function rpcPlan(method: string, params: Readonly<Record<string, string | number | boolean>>): LoadPlan {
  return { kind: "rpc", method, params, timeoutMs: VIEW_TIMEOUT_MS };
}

/** The one read of a run viewer's target. */
export function runLoadPlan(target: RunViewerTarget): LoadPlan {
  switch (target.kind) {
    case "traces":
      return target.scope === "job" ? rpcPlan("traces.job", { job_id: target.id }) : rpcPlan("traces.execution", { execution_id: target.id });
    case "runlog":
      return rpcPlan("workflow.logs", { execution_id: target.executionId, tail: RUN_LOG_TAIL, ...(target.step === undefined ? {} : { step: target.step }) });
    case "results":
      return rpcPlan("workflow.results", { execution_id: target.executionId, native: true });
  }
}

/** `run <id>`, `step <name>`, `job <id>`: what a traces view is of. */
export function tracesOf(target: Extract<RunViewerTarget, { kind: "traces" }>): string {
  if (target.scope === "job") return `job ${target.id}`;
  return target.step === undefined ? `run ${target.id}` : `step ${target.step}`;
}

/** The content of a run viewer's target from its reply, or `{ error }`. */
export function runReplyContent(target: RunViewerTarget, reply: unknown): ViewerContent | { error: string } {
  switch (target.kind) {
    case "traces": {
      const traces = tracesView(reply, tracesOf(target), target.step);
      return traces === null ? { error: "the traces are not readable" } : { kind: "traces", traces };
    }
    case "runlog": {
      const text = runLogText(reply);
      return text === null ? { error: "the run's log is not readable" } : { kind: "text", text };
    }
    case "results": {
      const results = resultsView(target.executionId, reply);
      return results === null ? { error: "the run's results are not readable" } : { kind: "results", results };
    }
  }
}

/** The kinds this module reads. */
export function isRunTarget(target: { kind: string }): target is RunViewerTarget {
  return target.kind === "traces" || target.kind === "runlog" || target.kind === "results";
}
