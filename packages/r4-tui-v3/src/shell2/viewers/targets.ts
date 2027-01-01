/**
 * What a viewer shows and how it is read (lane UX-S6b, task ux-s6b-08).
 * Pure: an Artifact or a Task verb in, a target out; a target in, the one
 * read out; a bridge reply in, the content out. Replies come off the wire:
 * every field is checked.
 *
 * Bridge methods (checked 2026-11-27 against
 * `r4/src/r4/companion/ui/bridge_server.py` and `citation_bridge.py`):
 * `get_job_log { job_id, tail_lines }` → `{ log, job_id }`;
 * `citation.open { sid }` → `{ sid, title, artifact_id, source_id, text, window, chunks }`;
 * `get_session_changes {}` → `{ changes: [{ path, diff_text, ... }] }`;
 * `workflow.detail { execution_id }` → `{ execution }`;
 * `workflow.package { workflow_name }` → the definition.
 * Added 2026-12-04 (shell2 parity J2, G2, G8; `bridge_server.py` `get_job`,
 * `traces_job`, `teamup_report`, `team_plan_bridge.py` `team_plan_result`):
 * `get_job { job_id }` → `{ job: { id, status, job_type, attempts } }` (the
 * local job manager, else the UMRS durable job); `traces.job { job_id }` →
 * `{ traces, count }`; `teamup.report { session_id }` → `{ report }`;
 * `team.plan_result { run_id }` → `{ status, plan, error, output }`.
 */

import type { Artifact, Task } from "../../../../r4-console-core/src/view/index";
import { idTail } from "../menu/actions";
import { jobView } from "./render-job";
import { agentTarget } from "./targets-agent";
import { logsTarget } from "./targets-team";
import { isRunTarget, runLoadPlan, runReplyContent, runTaskShape, type RunShape } from "./targets-run";
import {
  LOG_TAIL_LINES,
  type LoadPlan,
  type Refusal,
  VIEW_TIMEOUT_MS,
  type ViewerContent,
  type ViewerTarget,
} from "./types";

/** The fields every Artifact target carries. */
interface ArtifactBase {
  sid: string;
  title: string;
  artifactId: string;
  taskId?: string;
}

const ARTIFACT_SHAPES: Readonly<Record<string, (ref: string, base: ArtifactBase) => ViewerTarget>> = {
  file: (ref, base) => ({ kind: "file", path: ref, ...base }),
  table: (ref, base) => ({ kind: "file", path: ref, ...base }),
  diff: (ref, base) => ({ kind: "diff", path: ref, ...base }),
  dag: (ref, base) => ({ kind: "dag", executionId: ref, ...base }),
  log: (ref, base) => ({ kind: "log", jobId: ref, ...base }),
  terminal: (ref, base) => ({ kind: "terminal", blockId: ref, ...base }),
  citation: (ref, base) => ({ kind: "citation", citeSid: ref, ...base }),
};

/**
 * The viewer of an Artifact. Every target carries `sid: artifact.sessionId`,
 * `title: artifact.title` (or `artifact.ref` when the title is `""`) and
 * `artifactId: artifact.id`; and, when `artifact.producedBy?.taskId` is a
 * string, `taskId` set to it (else no `taskId` key).
 *
 * | `artifact.kind` | Result |
 * |---|---|
 * | `file`, `table` | `{ kind: "file", path: artifact.ref, ... }` |
 * | `diff` | `{ kind: "diff", path: artifact.ref, ... }` |
 * | `dag` | `{ kind: "dag", executionId: artifact.ref, ... }` |
 * | `log` | `{ kind: "log", jobId: artifact.ref, ... }` |
 * | `terminal` | `{ kind: "terminal", blockId: artifact.ref, ... }` |
 * | `citation` | `{ kind: "citation", citeSid: artifact.ref, ... }` |
 * | `figure` | `{ refused: "a figure is not drawn in the terminal: " + artifact.ref }` |
 * | any other | `{ refused: "no viewer for a " + artifact.kind }` |
 *
 * An `artifact.ref` that is `""` after `trim()` is refused first:
 * `{ refused: "the artifact names nothing to show" }`.
 */
export function artifactTarget(artifact: Artifact): ViewerTarget | Refusal {
  if (artifact.ref.trim() === "") return { refused: "the artifact names nothing to show" };
  if (artifact.kind === "figure") return { refused: `a figure is not drawn in the terminal: ${artifact.ref}` };
  // Own keys only: a wire kind such as "constructor" must not reach Object's prototype.
  const shape = Object.hasOwn(ARTIFACT_SHAPES, artifact.kind) ? ARTIFACT_SHAPES[artifact.kind] : undefined;
  if (shape === undefined) return { refused: `no viewer for a ${artifact.kind}` };
  const taskId = artifact.producedBy?.taskId;
  return shape(artifact.ref, {
    sid: artifact.sessionId,
    title: artifact.title === "" ? artifact.ref : artifact.title,
    artifactId: artifact.id,
    ...(typeof taskId === "string" ? { taskId } : {}),
  });
}

/**
 * The viewer a Task verb opens, or undefined when the verb has none (the
 * caller keeps its own meaning: `logs` enters the Task's Thread).
 *
 * | Verb | Task | Result |
 * |---|---|---|
 * | `dag` | `kind: "workflow"` | `{ kind: "dag", executionId: task.external?.runId ?? idTail(task.id) }` |
 * | `dag` | `kind: "step"` with `task.external?.runId` | `{ kind: "dag", executionId: task.external.runId }` |
 * | `dag` | `kind: "step"` without one, `task.parentId` starting with `"workflow:"` | `{ kind: "dag", executionId: idTail(task.parentId) }` |
 * | `logs` | `kind: "job"` | `{ kind: "job", jobId: task.external?.jobId ?? idTail(task.id) }` |
 * | `logs` | `kind: "step"` with `task.external?.jobId` | `{ kind: "job", jobId: task.external.jobId }` |
 * | `logs` | `teamup`, `role`, `loop`, `iteration`, a plan run or one of its agents | `logsTarget(task)` (`targets-team.ts`, 2026-12-24): the team-up's changelog, the role, the loop, the plan run |
 * | `report` | `kind: "teamup"` without a run id | `{ kind: "report", source: "teamup", id: idTail(task.id) }` |
 * | `traces`, `logs`, `results` | a workflow, or a step of one | `runTaskShape` (`targets-run.ts`, 2026-12-24): the run's traces, log or results |
 * | `details`, `events` | a sub-agent | `agentTarget` (`targets-agent.ts`, 2026-12-25): its facts, its raw events |
 * | anything else (other kinds, a step with no run) | `undefined` |
 *
 * 2026-12-04 (J2): a job Task comes only from the durable owner list
 * (`jobs.durable.list`), and a step's job is its UMRS job, so `logs` reads
 * the job (`get_job`: the attempts) and its traces, not `get_job_log`,
 * which reads only this session's local job manager. A `log` artifact keeps
 * `get_job_log`.
 *
 * Every target carries `sid: task.sessionId`, `taskId: task.id` and
 * `title`: `task.title` when not `""`, else `task.kind + " " + idTail(task.id)`.
 * An `executionId` or `jobId` that would be `""` gives `undefined`.
 */
export function taskTarget(task: Task, verb: string): ViewerTarget | undefined {
  // 2026-12-24 (audit D1, PRUN-3): `logs` of a team-up, a role, a loop, an
  // iteration or a plan run is that thing's viewer (`targets-team.ts`); it
  // opened a child Thread with no turns, or four lines of a plan's result.
  const own = verb === "logs" ? logsTarget(task) : agentTarget(task, verb);
  if (own !== undefined) return own;
  const key = taskKey(task);
  // 2026-12-24 (WJ-01, WJ-02, WJ-03): a run's traces, log and results
  // (`targets-run.ts`), where the rows above have nothing.
  const shape: TaskShape | RunShape | undefined = (Object.hasOwn(SHAPES, verb) ? SHAPES[verb]?.(task, key) : undefined) ?? runTaskShape(task, verb);
  if (shape === undefined) return undefined;
  return {
    ...shape,
    sid: task.sessionId,
    taskId: task.id,
    title: task.title === "" ? `${task.kind} ${idTail(task.id)}` : task.title,
  };
}

/** The id a Task's own record names: its external id, else its id's tail. */
function taskKey(task: Task): string {
  if (task.kind === "workflow") return task.external?.runId ?? idTail(task.id);
  if (task.kind === "job") return task.external?.jobId ?? idTail(task.id);
  return "";
}

function dagShape(task: Task, key: string): { kind: "dag"; executionId: string } | undefined {
  if (task.kind === "workflow") return key === "" ? undefined : { kind: "dag", executionId: key };
  if (task.kind !== "step") return undefined;
  const runId = task.external?.runId ?? (task.parentId?.startsWith("workflow:") ? idTail(task.parentId) : "");
  return runId === "" ? undefined : { kind: "dag", executionId: runId };
}

type TaskShape = { kind: "dag"; executionId: string } | { kind: "job"; jobId: string } | { kind: "report"; source: "teamup" | "plan"; id: string };

function logShape(task: Task, key: string): TaskShape | undefined {
  if (task.kind === "job") return key === "" ? undefined : { kind: "job", jobId: key };
  const runId = task.kind === "teamup" ? task.external?.runId : undefined;
  if (runId) return { kind: "report", source: "plan", id: runId };
  const jobId = task.kind === "step" ? task.external?.jobId : undefined;
  return jobId === undefined || jobId === "" ? undefined : { kind: "job", jobId };
}

function reportShape(task: Task): TaskShape | undefined {
  if (task.kind !== "teamup" || task.external?.runId !== undefined) return undefined;
  const id = idTail(task.id);
  return id === "" ? undefined : { kind: "report", source: "teamup", id };
}

const SHAPES: Readonly<Record<string, (task: Task, key: string) => TaskShape | undefined>> = {
  dag: (task, key) => dagShape(task, key),
  logs: (task, key) => logShape(task, key),
  report: (task) => reportShape(task),
};

/**
 * The one read of a target.
 *
 * | Kind | Plan |
 * |---|---|
 * | `file` | `{ kind: "file", path: target.path }` |
 * | `terminal` | `{ kind: "block", blockId: target.blockId }` |
 * | `diff` | `{ kind: "rpc", method: "get_session_changes", params: {}, timeoutMs: VIEW_TIMEOUT_MS }` |
 * | `dag` | `{ kind: "rpc", method: "workflow.detail", params: { execution_id: target.executionId }, timeoutMs: VIEW_TIMEOUT_MS }` |
 * | `log` | `{ kind: "rpc", method: "get_job_log", params: { job_id: target.jobId, tail_lines: LOG_TAIL_LINES }, timeoutMs: VIEW_TIMEOUT_MS }` |
 * | `citation` | `{ kind: "rpc", method: "citation.open", params: { sid: target.citeSid }, timeoutMs: VIEW_TIMEOUT_MS }`; with `source_id` and `title` when the target has a `sourceId`, and `project_id` when it has a `projectId` |
 * | `job` | `get_job { job_id }` (then `tracesPlan`) |
 * | `report` | `teamup.report { session_id }`, or `team.plan_result { run_id }` for a plan run |
 */
/** `citation.open` params: the label, and the passage handles the row
 * carried (2026-12-24, knowledge row Ci1; the classic `openParams` of
 * `lib/citation-preview.ts`: `source_id` goes with the `title`). */
function citationParams(target: Extract<ViewerTarget, { kind: "citation" }>): Record<string, string> {
  return {
    sid: target.citeSid,
    ...(target.sourceId ? { source_id: target.sourceId, title: target.title } : {}),
    ...(target.projectId ? { project_id: target.projectId } : {}),
  };
}

export function loadPlan(target: ViewerTarget): LoadPlan {
  if (isLocal(target)) return localPlan(target);
  switch (target.kind) {
    case "dag":
      return rpcPlan("workflow.detail", { execution_id: target.executionId });
    case "log":
      return rpcPlan("get_job_log", { job_id: target.jobId, tail_lines: LOG_TAIL_LINES });
    case "citation":
      return rpcPlan("citation.open", citationParams(target));
    case "job":
      return rpcPlan("get_job", { job_id: target.jobId });
    case "report":
      return reportPlan(target.source, target.id);
    default:
      return workLoadPlan(target);
  }
}

/** A run's traces, log and results (`targets-run.ts`), or a team-up, a loop
 * or a plan run (2026-12-24). */
function workLoadPlan(target: Extract<ViewerTarget, { kind: "team" | "loop" | "planrun" | "traces" | "runlog" | "results" }>): LoadPlan {
  return isRunTarget(target) ? runLoadPlan(target) : teamLoadPlan(target);
}

/** 2026-12-24: the first read of a team-up, a loop or a plan run;
 * `targets-team.ts` `readTeamTarget` sends it and the second one. */
function teamLoadPlan(target: Extract<ViewerTarget, { kind: "team" | "loop" | "planrun" }>): LoadPlan {
  switch (target.kind) {
    case "team":
      return target.part === "logs" ? rpcPlan("teamup.logs", { session_id: target.teamId }) : rpcPlan("teamup.status", { session_id: target.teamId });
    case "loop":
      return rpcPlan("research_loop.status", { loop_id: target.loopId });
    case "planrun":
      return rpcPlan("team.plan_result", { run_id: target.runId });
  }
}

type LocalTarget = Extract<ViewerTarget, { kind: "file" | "terminal" | "diff" | "shell" | "agent" | "agentlog" | "btw" }>;

const LOCAL_KINDS: ReadonlySet<string> = new Set(["file", "terminal", "diff", "shell", "agent", "agentlog", "btw"]);

/** A target whose plan is not one bridge verb by its kind alone. */
function isLocal(target: ViewerTarget): target is LocalTarget {
  return LOCAL_KINDS.has(target.kind);
}

/** The plans this console reads itself: a workspace file, a Thread block,
 * a diff (the session's edit from the bridge, or the working tree's with
 * git: lane knowledge, audit D1, 2026-12-24) and the live terminal. */
function localPlan(target: LocalTarget): LoadPlan {
  switch (target.kind) {
    case "file":
      return { kind: "file", path: target.path };
    case "terminal":
      return { kind: "block", blockId: target.blockId };
    case "diff":
      return target.source === "git" ? { kind: "git", path: target.path } : rpcPlan("get_session_changes", {});
    // `shell` is live; a sub-agent and the side questions have their own
    // readers (`targets-agent.ts`, `side-questions.ts`; 2026-12-25).
    default:
      return { kind: "live" };
  }
}

/** A team-up's report, or a plan run's result. */
function reportPlan(source: "teamup" | "plan", id: string): LoadPlan {
  return source === "plan" ? rpcPlan("team.plan_result", { run_id: id }) : rpcPlan("teamup.report", { session_id: id });
}

/** The second read of a job: its execution traces (`traces.job`). */
export function tracesPlan(jobId: string): LoadPlan {
  return rpcPlan("traces.job", { job_id: jobId });
}

function rpcPlan(method: string, params: Readonly<Record<string, string | number | boolean>>): LoadPlan {
  return { kind: "rpc", method, params, timeoutMs: VIEW_TIMEOUT_MS };
}

/** A field of a reply off the wire: an object, else undefined. */
function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;
}

/**
 * The second read of a DAG: the definition of the run's workflow, when the
 * `workflow.detail` reply names it. `detailReply.execution.workflow_name`
 * a non-empty string → `{ kind: "rpc", method: "workflow.package",
 * params: { workflow_name }, timeoutMs: VIEW_TIMEOUT_MS }`, with `version:
 * execution.workflow_version` when that is a non-empty string (WJ-11); else
 * (a reply of any other shape) `undefined`.
 */
export function packagePlan(detailReply: unknown): LoadPlan | undefined {
  const execution = recordOf(recordOf(detailReply)?.execution);
  const name = execution?.workflow_name;
  if (typeof name !== "string" || name === "") return undefined;
  // WJ-11 (2026-12-24): the definition of the version that ran. Without
  // `version` the server answers with the default version, so a run of
  // another version was drawn on the default version's steps.
  const version = execution?.workflow_version;
  return rpcPlan("workflow.package", typeof version === "string" && version !== "" ? { workflow_name: name, version } : { workflow_name: name });
}

/**
 * The content of a `log`, `citation` or `diff` target from its RPC reply,
 * or `{ error }`.
 *
 * | Kind | Reply | Content |
 * |---|---|---|
 * | `log` | an object whose `log` is a string | `{ kind: "text", text: reply.log }`; else `{ error: "the job log is not readable" }` |
 * | `citation` | an object whose `title`, `source_id` and `text` are strings | `{ kind: "citation", citation: { title, sourceId: source_id, artifactId, text, chunks } }` with `artifactId` = `reply.artifact_id` when a string else `""`, `chunks` = the items of `reply.chunks` that are finite numbers (`[]` when it is not an array); else `{ error: "the citation is not readable" }` |
 * | `diff` | an object whose `changes` is an array | the LAST item that is an object with a string `diff_text` whose `path` names `target.path` (the same path, also after a leading `./`; for an absolute `target.path`, its longest ending): `{ kind: "diff", path: target.path, diffText: diff_text }`; no such item: `target.reported` as the `diffText` when the target has one, else `{ error: "no change recorded for " + target.path }`; `changes` not an array: `target.reported` again, else `{ error: "the session changes are not readable" }` |
 * | `file`, `terminal`, `dag` | any | `{ error: target.kind + " is not read through one RPC" }` |
 */
export function replyContent(target: ViewerTarget, reply: unknown): ViewerContent | { error: string } {
  if (isRunTarget(target)) return runReplyContent(target, reply);
  switch (target.kind) {
    case "log":
      return logContent(reply);
    case "citation":
      return citationContent(reply);
    case "diff":
      return diffContent(target.path, reply, target.reported);
    case "report":
      return reportContent(target.source, reply);
    default:
      return { error: `${target.kind} is not read through one RPC` };
  }
}

function logContent(reply: unknown): ViewerContent | { error: string } {
  const log = recordOf(reply)?.log;
  return typeof log === "string" ? { kind: "text", text: log } : { error: "the job log is not readable" };
}

/** A team-up report is its text; a plan run's result is its status, plan,
 * error and the names of its outputs, one per line. */
function reportContent(source: "teamup" | "plan", reply: unknown): ViewerContent | { error: string } {
  const record = recordOf(reply);
  if (source === "teamup") {
    return typeof record?.report === "string" ? { kind: "text", text: record.report } : { error: "the report is not readable" };
  }
  return record === undefined ? { error: "the plan result is not readable" } : { kind: "text", text: planResultText(record) };
}

function planResultText(record: Record<string, unknown>): string {
  const word = (key: string): string => (typeof record[key] === "string" ? (record[key] as string) : "");
  const output = recordOf(record.output);
  const lines = [
    `status: ${word("status") || "?"}`,
    word("plan") === "" ? "" : `plan: ${word("plan")}`,
    word("error") === "" ? "" : `error: ${word("error")}`,
    output === undefined ? "" : `outputs: ${Object.keys(output).join(", ") || "none"}`,
  ];
  return lines.filter((line) => line !== "").join("\n");
}

/** A job viewer's content from `get_job` and (when it answered) `traces.job`;
 * `listed` is the job's row of the durable owner list, when the Tasks poll
 * has it (WJ-08, 2026-12-24), `utcOffsetMin` the user's clock. */
export function jobContent(jobId: string, reply: unknown, traces: unknown, listed?: unknown, utcOffsetMin?: number): ViewerContent | { error: string } {
  const job = jobView(jobId, reply, traces, listed, { utcOffsetMin });
  return job === null ? { error: "the job is not readable" } : { kind: "job", job };
}

function citationContent(reply: unknown): ViewerContent | { error: string } {
  const record = recordOf(reply);
  if (typeof record?.title !== "string" || typeof record.source_id !== "string" || typeof record.text !== "string") {
    return { error: "the citation is not readable" };
  }
  const chunks = Array.isArray(record.chunks) ? record.chunks.filter(isFiniteNumber) : [];
  return {
    kind: "citation",
    citation: {
      title: record.title,
      sourceId: record.source_id,
      artifactId: typeof record.artifact_id === "string" ? record.artifact_id : "",
      text: record.text,
      chunks,
    },
  };
}

/**
 * What a citation whose passage could not be read shows (2026-12-25, audit
 * Ci3): the preview its row carried, and why it is only that. Undefined for
 * any other target, and for a row that carried no preview: the plain error.
 */
export function citationPreview(target: ViewerTarget, why: string): ViewerContent | undefined {
  if (target.kind !== "citation" || (target.preview ?? "").trim() === "") return undefined;
  return { kind: "citation", citation: { title: target.title, sourceId: target.sourceId ?? "", artifactId: "", text: target.preview as string, chunks: [], unread: why } };
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** How well a change's path names `path`: 0 not at all, else the length
 * of the change's path (the longest one wins), more for the same path. A
 * change's path is relative to the session's working directory; the path
 * of an edit row is the one the write tool was given, which may start
 * with `./` or be absolute; only an absolute one is matched by its end
 * (2026-12-24, parity row G01; until then only the same path matched). */
function pathRank(change: Record<string, unknown> | undefined, path: string): number {
  const own = change?.path;
  if (typeof own !== "string" || own === "" || typeof change?.diff_text !== "string") return 0;
  const wanted = path.replace(/^(?:\.\/)+/u, "");
  if (own === wanted) return Number.MAX_SAFE_INTEGER;
  return /^[/~]/u.test(wanted) && wanted.endsWith(`/${own}`) ? own.length : 0;
}

function diffContent(path: string, reply: unknown, reported?: string): ViewerContent | { error: string } {
  const changes = recordOf(reply)?.changes;
  if (!Array.isArray(changes)) return reported ? { kind: "diff", path, diffText: reported } : { error: "the session changes are not readable" };
  // The last change of the best-named path.
  let best: { rank: number; text: string } = { rank: 0, text: "" };
  for (const item of changes) {
    const change = recordOf(item);
    const rank = pathRank(change, path);
    if (rank > 0 && rank >= best.rank) best = { rank, text: change?.diff_text as string };
  }
  if (best.rank > 0) return { kind: "diff", path, diffText: best.text };
  // What the write tool reported, when the session's record lacks the file.
  return reported ? { kind: "diff", path, diffText: reported } : { error: `no change recorded for ${path}` };
}

/**
 * A failed read as one line: the message of an `Error` (else `String(err)`),
 * its first line, trimmed; `"the read failed"` when that is `""`.
 */
export function errorText(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  const first = (message.split("\n")[0] ?? "").trim();
  return first === "" ? "the read failed" : first;
}
