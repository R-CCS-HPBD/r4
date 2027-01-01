/**
 * The verbs of a run and of a job in a viewer's `.` menu (lane runs,
 * 2026-12-24; audit WJ-10, WJ-04, WJ-03, WJ-08, keys C1, C23, C35). The
 * classic execution overlay acted with letters (`T` traces, `x` cancel, `r`
 * results, `a` approve); here each is a verb of the menu of what is shown.
 * Pure: the viewer's state in, the verbs out; `controller.ts` runs them.
 *
 * | Viewer | Verbs (before `whole page` and `read again`) |
 * |---|---|
 * | a run's graph | `approve gate`, `reject gate` (while a step waits), `logs`, `traces`, `results`, `definition`, `job` (the run's durable job), `stop` (while it is live; asks first), `copy run id` |
 * | a job | `graph` (the run it belongs to), `stop` (live; asks first), `retry` (ended), `copy job id` |
 * | a job the agent started in this session | `log` (the end of its output), `stop` (while it runs; asks first; `stop_job`), `copy job id` (2026-12-31) |
 * | traces, a run's log | `graph` (or `job`), the other of `logs` / `traces`, a copy verb |
 * | results | `save to <destination>`, `open <file>` for what a save wrote, `graph`, `copy run id` |
 */

import { safeText } from "../../../../r4-console-core/src/render/index";
import { REJECT_GATE, questionOf } from "../menu/confirm";
import { VERB_LABELS } from "../menu/vocab";
import { stepState } from "./dag-model";
import { downloadedText, withDownload } from "./render-results";
import type { DagModel, JobView, ViewerContent, ViewerKind, ViewerState, ViewerTarget } from "./types";
import type { KindVerbs, ViewerVerb } from "./verbs";

/** A stop or a save can take longer than a read. */
export const VERB_TIMEOUT_MS = 30_000;
export const DOWNLOAD_TIMEOUT_MS = 300_000;
/** A save offers at most this many of its files as `open` verbs. */
export const OPEN_FILES_MAX = 6;
/** A question is the title row of its menu, which is one row cut at the
 * column's edge: it stays this short, and names no id (the head row and the
 * verb under it name the run, the step, the job). At 120 columns
 * `stop run <id>? it cannot be resumed` lost its last word. */
export const CONFIRM_MAX = 36;
/** The files a save wrote that the file viewer can show as text: an
 * `open` verb for a checkpoint or a parquet file would show noise. */
export const TEXT_FILE = /\.(md|txt|log|json|jsonl|csv|tsv|ya?ml|toml|html?|xml|py|sh|out|err)$/iu;

type Base = Pick<ViewerTarget, "sid" | "taskId" | "title">;

function baseOf(target: ViewerTarget): Base {
  return { sid: target.sid, title: target.title, ...(target.taskId === undefined ? {} : { taskId: target.taskId }) };
}

function copyVerb(label: string, text: string): ViewerVerb {
  return { id: "copy", label, run: { kind: "copy", text, done: `copied ${text}` } };
}

function content<K extends ViewerContent["kind"]>(state: ViewerState, kind: K): Extract<ViewerContent, { kind: K }> | undefined {
  const load = state.load;
  return load.phase === "ready" && load.content.kind === kind ? (load.content as Extract<ViewerContent, { kind: K }>) : undefined;
}

/** A status word under which a run or a job still moves. */
function liveStatus(status: string): boolean {
  const state = stepState(status);
  return status !== "" && (state === "running" || state === "waiting" || state === "needsYou");
}

// ── opening another viewer of the same run ─────────────────────────────────

function graphVerb(base: Base, executionId: string): ViewerVerb {
  return { id: "graph", label: VERB_LABELS.graph, run: { kind: "open", target: { ...base, kind: "dag", executionId } } };
}

function logsVerb(base: Base, executionId: string, step?: string): ViewerVerb {
  return { id: "logs", label: VERB_LABELS.logs, run: { kind: "open", target: { ...base, kind: "runlog", executionId, ...(step === undefined ? {} : { step }) } } };
}

function tracesVerb(base: Base, scope: "execution" | "job", id: string): ViewerVerb {
  return { id: "traces", label: VERB_LABELS.traces, run: { kind: "open", target: { ...base, kind: "traces", scope, id } } };
}

function resultsVerb(base: Base, executionId: string): ViewerVerb {
  return { id: "results", label: VERB_LABELS.results, run: { kind: "open", target: { ...base, kind: "results", executionId } } };
}

function jobVerb(base: Base, jobId: string): ViewerVerb {
  return { id: "job", label: "job", run: { kind: "open", target: { sid: base.sid, title: `job ${jobId}`, kind: "job", jobId } } };
}

// ── a run's graph ───────────────────────────────────────────────────────────

/** `approve gate` and `reject gate` while a step waits at a manual gate
 * (`workflow.approve_gate { execution_id, step_name, approved }`, WJ-04).
 * The id names the step: a menu opened for one gate never answers the next
 * one the run reached under it (2026-12-25). */
function gateVerbs(executionId: string, model: DagModel | undefined): ViewerVerb[] {
  const gate = model?.attention?.kind === "gate" ? model.attention.step : undefined;
  if (gate === undefined) return [];
  const answer = (id: string, label: string, approved: boolean, done: string): ViewerVerb => ({
    id,
    label,
    run: { kind: "rpc", method: "workflow.approve_gate", params: { execution_id: executionId, step_name: gate, approved }, done, reload: true, timeoutMs: VERB_TIMEOUT_MS },
    ...(approved ? {} : { confirm: questionOf(REJECT_GATE) }),
  });
  return [answer(`approve:${gate}`, `approve gate ${gate}`, true, `approved ${gate}: the run goes on`), answer(`reject:${gate}`, `reject gate ${gate}`, false, `rejected ${gate}`)];
}

/** The definition page of the version that ran (`/workflow show name@version`,
 * routed to the page by `commands/routes.ts`). */
function definitionVerb(model: DagModel | undefined): ViewerVerb[] {
  const ref = model?.label ?? model?.workflow ?? "";
  return ref === "" ? [] : [{ id: "definition", label: "definition", run: { kind: "command", line: `/workflow show ${ref}` } }];
}

/** `stop`, while the run has not ended; it asks first (the classic overlay's
 * `x` did not: a run cannot be started again from where it stopped). */
function stopRunVerb(executionId: string, model: DagModel | undefined): ViewerVerb[] {
  if (model === undefined || !liveStatus(model.status) || model.attention?.kind === "stopping") return [];
  const run = { kind: "rpc" as const, method: "workflow.cancel", params: { execution_id: executionId }, done: "stop requested: the run ends at its next step boundary", reload: true, timeoutMs: VERB_TIMEOUT_MS };
  return [{ id: "stop", label: VERB_LABELS.stop, run, confirm: questionOf(run.method) }];
}

function dagVerbs(state: ViewerState): ViewerVerb[] {
  const target = state.target;
  if (target.kind !== "dag") return [];
  const model = content(state, "dag")?.model;
  const base = baseOf(target);
  const id = target.executionId;
  const job = model?.facts?.jobId;
  return [
    ...gateVerbs(id, model),
    logsVerb(base, id),
    tracesVerb(base, "execution", id),
    resultsVerb(base, id),
    ...definitionVerb(model),
    ...(job === undefined ? [] : [jobVerb(base, job)]),
    ...stopRunVerb(id, model),
    copyVerb("copy run id", id),
  ];
}

// ── a job ───────────────────────────────────────────────────────────────────

/** Stop while it lives (asks first), retry once it ended badly: the
 * companion's `/job cancel|retry <id>`, as the Tasks row sends them. */
function jobLifecycle(jobId: string, job: JobView | undefined): ViewerVerb[] {
  if (job === undefined) return [];
  if (liveStatus(job.status)) return [{ id: "stop", label: VERB_LABELS.stop, run: { kind: "command", line: `/job cancel ${jobId}` }, confirm: questionOf("/job cancel") }];
  const state = stepState(job.status);
  return state === "failed" || state === "stopped" ? [{ id: "retry", label: VERB_LABELS.retry, run: { kind: "command", line: `/job retry ${jobId}` } }] : [];
}

/** What `stop_job` answered (`{ stopped }`): it says whether anything was
 * stopped. The Compute page's row says the same words. */
export function jobStoppedText(jobId: string, reply: unknown): string {
  const stopped = typeof reply === "object" && reply !== null && (reply as { stopped?: unknown }).stopped === true;
  const name = safeText(jobId);
  return stopped ? `job ${name} stopped` : `job ${name} was not running: nothing was stopped`;
}

/** A job the agent started in this session (UX review 2026-12-30,
 * persona-12): its stop is the companion's `stop_job`, never `/job cancel`
 * (that one asks the durable service, which does not know the job), it has
 * no retry, and its output is one verb away. */
function sessionJobVerbs(target: Extract<ViewerTarget, { kind: "job" }>, job: JobView): ViewerVerb[] {
  const id = target.jobId;
  const log: ViewerVerb = { id: "log", label: "log", run: { kind: "open", target: { sid: target.sid, title: `job ${id}`, kind: "log", jobId: id } } };
  const run = { kind: "rpc" as const, method: "stop_job", params: { job_id: id }, done: `job ${id} stopped`, said: (reply: unknown) => jobStoppedText(id, reply), reload: true, timeoutMs: VERB_TIMEOUT_MS };
  const stop: ViewerVerb[] = liveStatus(job.status) ? [{ id: "stop", label: VERB_LABELS.stop, run, confirm: questionOf(run.method) }] : [];
  return [log, ...stop, copyVerb("copy job id", id)];
}

function jobVerbs(state: ViewerState): ViewerVerb[] {
  const target = state.target;
  if (target.kind !== "job") return [];
  const job = content(state, "job")?.job;
  if (job?.session === true) return sessionJobVerbs(target, job);
  const run = job?.executionId;
  const graph = run === undefined ? [] : [graphVerb({ sid: target.sid, title: `run ${run}` }, run)];
  return [...graph, ...jobLifecycle(target.jobId, job), copyVerb("copy job id", target.jobId)];
}

// ── traces, a run's log ─────────────────────────────────────────────────────

function tracesVerbs(state: ViewerState): ViewerVerb[] {
  const target = state.target;
  if (target.kind !== "traces") return [];
  const base = baseOf(target);
  if (target.scope === "job") return [jobVerb(base, target.id), copyVerb("copy job id", target.id)];
  return [graphVerb(base, target.id), logsVerb(base, target.id, target.step), resultsVerb(base, target.id), copyVerb("copy run id", target.id)];
}

function runlogVerbs(state: ViewerState): ViewerVerb[] {
  const target = state.target;
  if (target.kind !== "runlog") return [];
  const base = baseOf(target);
  const id = target.executionId;
  const traces: ViewerVerb = { ...tracesVerb(base, "execution", id), run: { kind: "open", target: { ...base, kind: "traces", scope: "execution", id, ...(target.step === undefined ? {} : { step: target.step }) } } };
  return [graphVerb(base, id), traces, resultsVerb(base, id), copyVerb("copy run id", id)];
}

// ── results ─────────────────────────────────────────────────────────────────

/** Where a save puts a run's outputs: a folder of the workspace named after
 * the run (the bridge resolves it from its working directory). */
export function resultsDestination(executionId: string): string {
  // The whole id: two runs whose ids start alike must not share a folder.
  // The id comes off the wire and becomes a path, so anything but a plain
  // name character is replaced, and a name of dots alone is not used.
  const name = executionId.replace(/[^A-Za-z0-9._-]/gu, "_").replace(/^\.+/u, "_");
  return `results/${name === "" ? "run" : name}`;
}

/** A menu row names the folder while it is short; a long id (a UUID) is in
 * the toast and in the viewer's `saved to` row, whole. */
export const SAVE_LABEL_MAX = 40;

function saveLabel(destination: string): string {
  const whole = `save to ${destination}`;
  return whole.length <= SAVE_LABEL_MAX ? whole : "save the files under results/";
}

function foldDownload(destination: string): (content: ViewerContent, reply: unknown) => ViewerContent {
  return (now, reply) => (now.kind === "results" ? { kind: "results", results: withDownload(now.results, reply, destination) } : now);
}

/** `save to results/<id>`: `workflow.results { native: true, destination }`
 * (WJ-03: the bridge could download, no shell asked it to). Offered while
 * the manifest lists an output file. */
function saveVerb(executionId: string, outputs: number): ViewerVerb[] {
  if (outputs === 0) return [];
  const destination = resultsDestination(executionId);
  return [
    {
      id: "save",
      label: saveLabel(destination),
      run: {
        kind: "rpc",
        method: "workflow.results",
        params: { execution_id: executionId, native: true, destination },
        started: `saving the outputs to ${destination}…`,
        done: (reply) => downloadedText(reply, destination),
        timeoutMs: DOWNLOAD_TIMEOUT_MS,
        fold: foldDownload(destination),
      },
    },
  ];
}

/** The last part of a path. */
function baseName(path: string): string {
  return path.split(/[\\/]/u).filter((part) => part !== "").at(-1) ?? path;
}

/** `open <file>` for the first text files a save wrote: the file viewer
 * reads them where they are (it refuses a file outside the workspace, and
 * says so). */
function openVerbs(base: Base, downloaded: readonly string[] | undefined): ViewerVerb[] {
  const text = (downloaded ?? []).filter((path) => TEXT_FILE.test(path));
  return text.slice(0, OPEN_FILES_MAX).map((path) => ({
    id: `open:${path}`,
    label: `open ${baseName(path)}`,
    run: { kind: "open", target: { sid: base.sid, title: baseName(path), kind: "file", path } },
  }));
}

function resultsVerbs(state: ViewerState): ViewerVerb[] {
  const target = state.target;
  if (target.kind !== "results") return [];
  const results = content(state, "results")?.results;
  const base = baseOf(target);
  const id = target.executionId;
  const save = results?.native === true ? saveVerb(id, results.total) : [];
  return [...save, ...openVerbs(base, results?.downloaded), graphVerb(base, id), copyVerb("copy run id", id)];
}

/** The rows this lane adds to `KIND_VERBS` (`verbs.ts`). */
export const RUN_KIND_VERBS: Readonly<Partial<Record<ViewerKind, KindVerbs>>> = {
  dag: dagVerbs,
  job: jobVerbs,
  traces: tracesVerbs,
  runlog: runlogVerbs,
  results: resultsVerbs,
};
