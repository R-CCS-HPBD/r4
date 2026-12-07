/**
 * The restart rebuild (plan section 2.6, "Restart"): team-ups, loops and
 * workflow runs are server-owned, so the tree is built from the stores'
 * first fetch on launch and kept fresh by a poll. Pure: this module says
 * which bridge RPCs to send, folds a reply into `TaskSources` and turns the
 * sources into `task.upsert` ops with the core's projection. The mount
 * sends the requests and applies the ops.
 *
 * Sub-agents are not polled here: the wire projection (`project()`) already
 * makes their Tasks, under the wire's agent id.
 */

import {
  type JobSource,
  type LoopSource,
  type TaskSources,
  type TaskUpsert,
  type TeamRunSource,
  type TeamSource,
  type WorkflowSource,
  changedUpserts,
  projectJob,
  projectLoop,
  projectTasks,
  projectTeam,
  projectTeamRun,
  projectWorkflow,
  taskEnded,
  taskIds,
  taskUpsertOps,
} from "../../../../r4-console-core/src/tasks/index";
import { type SessionView, type TaskUpsertOp, tableGet } from "../../../../r4-console-core/src/view/index";
import { POLL_DETAIL_MAX, POLL_TIMEOUT_MS, type PollRequest as StringPollRequest } from "./types";

type Rec = Record<string, unknown>;
type PollRequest = Omit<StringPollRequest, "params"> & {
  params: Readonly<Record<string, string | number>>;
};
type RowOf<T> = T extends readonly (infer R)[] ? R : never;
type SourceRows = TeamSource | LoopSource | WorkflowSource;
type SourceKey = "teams" | "loops" | "workflows";
type IdKey = "session_id" | "loop_id" | "execution_id";

export const OWNER_LIST_LIMIT = 50;
export const OWNER_LIST_MAX_PAGES = 25;
export const OWNER_LIST_MAX_ROWS = 2_500;
export const OWNER_LIST_CURSOR_MAX = 512;

function request(method: string, params: Readonly<Record<string, string | number>> = {}): PollRequest {
  return { method, params, timeoutMs: POLL_TIMEOUT_MS };
}

function isRec(value: unknown): value is Rec {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasId(row: Rec, key: IdKey): boolean {
  return typeof row[key] === "string" && row[key] !== "";
}

function idOf(row: SourceRows, key: IdKey): string {
  return row[key as keyof typeof row] as string;
}

function liveRoot(id: string, tasks: readonly TaskUpsert[]): boolean {
  const root = tasks.find((task) => task.id === id);
  return root?.state !== undefined && !taskEnded(root.state);
}

function detailOf<T extends SourceRows>(
  rows: readonly T[] | undefined,
  method: string,
  idKey: IdKey,
  project: (row: T) => TaskUpsert[],
  rootId: (id: string) => string,
): PollRequest[] {
  return (rows ?? [])
    .filter((row) => liveRoot(rootId(idOf(row, idKey)), project(row)))
    .slice(0, POLL_DETAIL_MAX)
    .map((row) => request(method, { [idKey]: idOf(row, idKey) }));
}

function mergeList<T extends SourceRows>(
  oldRows: readonly T[] | undefined,
  rows: readonly unknown[],
  idKey: IdKey,
): T[] {
  const old = new Map((oldRows ?? []).map((row) => [idOf(row, idKey), row]));
  const merged = new Map<string, T>();
  for (const row of rows.filter((row): row is Rec => isRec(row) && hasId(row, idKey))) {
    const id = row[idKey] as string;
    merged.set(id, { ...old.get(id), ...row } as T);
  }
  return [...merged.values()];
}

function mergeRow<T extends SourceRows>(oldRows: readonly T[] | undefined, row: T, idKey: IdKey): T[] {
  const id = idOf(row, idKey);
  const merged = new Map((oldRows ?? []).map((old) => [idOf(old, idKey), old]));
  merged.set(id, { ...merged.get(id), ...row });
  return [...merged.values()];
}

function foldList<K extends SourceKey>(
  sources: TaskSources,
  key: K,
  rowsKey: string,
  idKey: IdKey,
  result: Rec,
): TaskSources {
  const rows = result[rowsKey];
  if (!Array.isArray(rows)) return sources;
  const oldRows = sources[key] as readonly RowOf<TaskSources[K]>[] | undefined;
  return { ...sources, [key]: mergeList<RowOf<TaskSources[K]>>(oldRows, rows, idKey) };
}

function foldRow<K extends SourceKey>(
  sources: TaskSources,
  key: K,
  idKey: IdKey,
  result: Rec,
): TaskSources {
  if (!hasId(result, idKey)) return sources;
  const row = result as RowOf<TaskSources[K]>;
  const oldRows = sources[key] as readonly RowOf<TaskSources[K]>[] | undefined;
  return { ...sources, [key]: mergeRow<RowOf<TaskSources[K]>>(oldRows, row, idKey) };
}

function foldWorkflow(sources: TaskSources, result: Rec): TaskSources {
  const execution = result.execution;
  if (!isRec(execution) || !hasId(execution, "execution_id")) return sources;
  return { ...sources, workflows: mergeRow(sources.workflows, execution as unknown as WorkflowSource, "execution_id") };
}

/** Own only a complete raw owner page. A non-empty cursor says that the
 * runtime must collect the remaining pages before anything can be retired. */
function incompleteOwnerPage(result: Rec): boolean {
  return result.next_cursor !== undefined && result.next_cursor !== null && result.next_cursor !== "";
}

/** Fold one complete A105-S6a `GET /umrs/workflows/executions` response.
 * Pagination belongs to the runtime; a partial page leaves all prior rows. */
export function foldWorkflowExecutions(sources: TaskSources, result: unknown): TaskSources {
  if (!isRec(result) || incompleteOwnerPage(result)) return sources;
  return foldList(sources, "workflows", "executions", "execution_id", result);
}

const JOB_ALIASES = {
  type: ["type", "job_type"],
  createdAt: ["createdAt", "created_at"],
  updatedAt: ["updatedAt", "updated_at"],
  stateReason: ["stateReason", "state_reason"],
  terminalReason: ["terminalReason", "terminal_reason"],
} as const;

function textOf(row: Rec, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = row[key];
    if (typeof value === "string" && value !== "") return value;
  }
  return undefined;
}

function jobSource(row: Rec): JobSource | undefined {
  const id = textOf(row, ["id", "job_id"]);
  const rawStatus = textOf(row, ["status", "state"]);
  if (!id || !rawStatus) return undefined;
  const job: Rec = { ...row, id, status: rawStatus === "all_complete" ? "completed" : rawStatus };
  for (const [field, aliases] of Object.entries(JOB_ALIASES)) {
    const value = textOf(row, aliases);
    if (value !== undefined) job[field] = value;
  }
  return job as unknown as JobSource;
}

function mergeJobs(oldRows: readonly JobSource[] | undefined, rows: readonly unknown[]): JobSource[] {
  const old = new Map((oldRows ?? []).map((job) => [job.id, job]));
  const merged = new Map<string, JobSource>();
  for (const row of rows) {
    if (!isRec(row)) continue;
    const job = jobSource(row);
    if (job) merged.set(job.id, { ...old.get(job.id), ...job });
  }
  return [...merged.values()];
}

function mergeJob(oldRows: readonly JobSource[] | undefined, job: JobSource): JobSource[] {
  const merged = new Map((oldRows ?? []).map((old) => [old.id, old]));
  merged.set(job.id, { ...merged.get(job.id), ...job });
  return [...merged.values()];
}

/** Fold one complete durable `GET /umrs/jobs` response, with the same
 * no-partial-snapshot rule as executions. Raw specs and attempts stay on the
 * normalized row so later detail reads never reduce it to a list summary. */
export function foldDurableJobs(sources: TaskSources, result: unknown): TaskSources {
  if (!isRec(result) || incompleteOwnerPage(result) || !Array.isArray(result.jobs)) return sources;
  return { ...sources, jobs: mergeJobs(sources.jobs, result.jobs) };
}

/** `get_job` is an existing bridge detail RPC; its durable fallback answers
 * `{job}` after the session-local job manager misses. */
function foldDurableJob(sources: TaskSources, result: Rec): TaskSources {
  if (!isRec(result.job)) return sources;
  const job = jobSource(result.job);
  return job ? { ...sources, jobs: mergeJob(sources.jobs, job) } : sources;
}

/** One `team.runs` row that is a plan or spec run: a team-up (`kind: "team"`)
 * is `teamup.list`'s, as in the classic store (`stores/teams.ts`). */
function planRow(row: unknown): TeamRunSource | undefined {
  if (!isRec(row) || row.kind === "team") return undefined;
  return typeof row.run_id === "string" && row.run_id !== "" ? (row as unknown as TeamRunSource) : undefined;
}

/** Fold `team.runs` (ADR-092, shell2 parity G8 2026-12-04): the rows replace
 * the plan runs; `runs` not an array leaves them. */
function foldPlans(sources: TaskSources, result: Rec): TaskSources {
  if (!Array.isArray(result.runs)) return sources;
  const plans = new Map<string, TeamRunSource>();
  for (const row of result.runs) {
    const plan = planRow(row);
    if (plan && !plans.has(plan.run_id)) plans.set(plan.run_id, plan);
  }
  return { ...sources, plans: [...plans.values()] };
}

const FOLDERS: Readonly<Record<string, (sources: TaskSources, result: Rec) => TaskSources>> = {
  "team.runs": foldPlans,
  "teamup.list": (sources, result) => foldList(sources, "teams", "sessions", "session_id", result),
  "loops.list": (sources, result) => foldList(sources, "loops", "loops", "loop_id", result),
  "teamup.status": (sources, result) => foldRow(sources, "teams", "session_id", result),
  "loops.status": (sources, result) => foldRow(sources, "loops", "loop_id", result),
  "workflow.executions.list": foldWorkflowExecutions,
  "jobs.durable.list": foldDurableJobs,
  "workflow.detail": foldWorkflow,
  "get_job": foldDurableJob,
};

/** The first fetch on launch, and the start of every poll: the two live
 * stores, then both raw owner inventories at the bridge's bounded page size.
 * No `fields` or `summary` projection is requested: execution steps and job
 * specs/attempts remain available. The runtime follows `next_cursor` with the
 * same limit and folds only one aggregate, complete page. */
export function listRequests(): PollRequest[] {
  return [
    request("teamup.list"),
    request("loops.list"),
    request("workflow.executions.list", { limit: OWNER_LIST_LIMIT }),
    request("jobs.durable.list", { limit: OWNER_LIST_LIMIT }),
    // Last, so the earlier order stays (2026-12-04, G8): TeamService plan runs.
    request("team.runs"),
  ];
}

/**
 * The detail requests of one poll: one per row whose root Task has not
 * ended, at most `POLL_DETAIL_MAX` per kind (the first ones in the order of
 * the sources), teams first, then loops, workflow runs and durable jobs:
 *
 * | Kind | Live when | Request |
 * |---|---|---|
 * | team | the Task `taskIds.teamup(session_id)` of `projectTeam(team)` has a state for which `taskEnded` is false | `teamup.status { session_id }` |
 * | loop | the Task `taskIds.loop(loop_id)` of `projectLoop(loop)` likewise | `loops.status { loop_id }` |
 * | workflow run | the Task `taskIds.workflow(execution_id)` of `projectWorkflow(run)` likewise | `workflow.detail { execution_id }` |
 * | durable job | the Task of `projectJob(job)` likewise | `get_job { job_id }` |
 *
 * Every request has `timeoutMs: POLL_TIMEOUT_MS`. Agents of the sources are
 * ignored. `get_job` is an existing bridge RPC with a durable-job fallback.
 */
function jobDetails(rows: readonly JobSource[] | undefined): PollRequest[] {
  return (rows ?? [])
    .filter((job) => !taskEnded(projectJob(job).state ?? "stopped"))
    .slice(0, POLL_DETAIL_MAX)
    .map((job) => request("get_job", { job_id: job.id }));
}

export function detailRequests(sources: TaskSources): PollRequest[] {
  return [
    ...detailOf(sources.teams, "teamup.status", "session_id", projectTeam, taskIds.teamup),
    ...detailOf(sources.loops, "loops.status", "loop_id", projectLoop, taskIds.loop),
    ...detailOf(sources.workflows, "workflow.detail", "execution_id", projectWorkflow, taskIds.workflow),
    ...jobDetails(sources.jobs),
  ];
}

const POLLED_KINDS = new Set(["teamup", "role", "loop", "iteration"]);

/** Mark work retired only by an owner list that actually completed. An
 * unrelated old wire workflow/job must not be stopped by a team/loop poll or
 * by an owner verb that has never returned a usable terminal page. */
function retireMissing(
  view: SessionView | undefined,
  current: readonly TaskUpsert[],
  at: number,
  includeWorkflows: boolean,
  includeJobs: boolean,
): TaskUpsert[] {
  if (!view) return [...current];
  const kinds = new Set(POLLED_KINDS);
  if (includeWorkflows) kinds.add("workflow").add("step");
  if (includeJobs) kinds.add("job");
  const present = new Set(current.map((task) => task.id));
  const retired = view.tasks.order.flatMap((id) => {
    const task = tableGet(view.tasks, id);
    if (!task || !kinds.has(task.kind) || present.has(id) || taskEnded(task.state)) return [];
    return [{ ...task, state: "stopped" as const, activity: `no longer listed by the server (${task.activity ?? task.title})`, endedAt: at }];
  });
  return [...current, ...retired];
}

type ExecutionWithJob = WorkflowSource & { durable_job_id?: unknown };

function jobParents(workflows: readonly WorkflowSource[] | undefined): ReadonlyMap<string, string> {
  const parents = new Map<string, string>();
  for (const run of workflows ?? []) {
    const jobId = (run as ExecutionWithJob).durable_job_id;
    if (typeof jobId === "string" && jobId !== "") parents.set(jobId, taskIds.workflow(run.execution_id));
  }
  return parents;
}

function polledTasks(sources: TaskSources): TaskUpsert[] {
  const { teams, loops, workflows, jobs } = sources;
  const parents = jobParents(workflows);
  const jobTasks = (jobs ?? []).map((job) => projectJob(job, parents.get(job.id)));
  const planTasks = (sources.plans ?? []).map(projectTeamRun);
  return [...projectTasks({ teams, loops, workflows }), ...jobTasks, ...planTasks];
}

/**
 * `sources` with the reply to `request` folded in. Never changes its
 * arguments. Returns the SAME `sources` object when the method is not one
 * of the nine below, when `result` is not a plain object, or when the
 * reply lacks what its row says.
 *
 * | Method | Reply | Effect |
 * |---|---|---|
 * | `teamup.list` | `{ sessions: row[] }` | `teams` becomes the reply's rows, in the reply's order. A row is kept only when it is an object with a non-empty string `session_id`. Each row is merged over the row the sources had for the same `session_id` (`{ ...old, ...row }`), so `agents` of an earlier status stays. A team the reply no longer lists is dropped. `sessions` not an array: unchanged. |
 * | `loops.list` | `{ loops: row[] }` | The same for `loops`, keyed by `loop_id` (so `recent_iterations`, `started_at`, `completed_at` of an earlier status stay). |
 * | `teamup.status` | a team row with `session_id` | Merged over the team with that `session_id` in place (`{ ...old, ...result }`), or appended when there is none. No non-empty string `session_id`: unchanged. |
 * | `loops.status` | a loop row with `loop_id` | The same for `loops`. |
 * | `workflow.executions.list` | a complete raw `{ executions }` page | Replaces `workflows`, deduplicated by `execution_id`; a non-empty cursor leaves them unchanged. |
 * | `jobs.durable.list` | a complete raw `{ jobs }` page | Replaces and normalizes `jobs`, retaining raw fields; a non-empty cursor leaves them unchanged. |
 * | `workflow.detail` | `{ execution: run }` | `execution` merged over the run with the same `execution_id` in `workflows`, or appended. `execution` not an object, or without a non-empty string `execution_id`: unchanged. |
 * | `get_job` | `{ job: row }` | The durable or session-local job is normalized and merged by `job_id`/`id`. Invalid or id-less rows are unchanged. |
 * | `team.runs` | `{ runs: row[] }` | `plans` becomes the rows with a non-empty string `run_id` whose `kind` is not `team` (a team-up is `teamup.list`'s), the first of a repeated id. Each is a `teamup` Task `teamrun:<run_id>` with `external.runId` (2026-12-04, G8). `runs` not an array: unchanged. |
 *
 * `agents` are never touched here; the wire projection owns them.
 */
export function foldReply(sources: TaskSources, request: Pick<PollRequest, "method">, result: unknown): TaskSources {
  if (!Object.hasOwn(FOLDERS, request.method) || !isRec(result)) return sources;
  return FOLDERS[request.method]!(sources, result);
}

/**
 * The `task.upsert` ops that bring session `sid` up to `sources`:
 * `taskUpsertOps(sid, changed, after, at)` where `changed` is
 * `changedUpserts(view, retireMissing(...polledTasks(...)))`; agents are left
 * to the wire projection, while a workflow's `durable_job_id` attaches that
 * job once, beneath its run. `after` is `view.lastSeq`, or 0 without a view.
 * A live polled Task absent from the latest complete sources becomes `stopped`
 * with `no longer listed by the server`, rather than remaining a ghost. A poll
 * that changes nothing gives `[]`.
 */
export function pollOps(view: SessionView | undefined, sid: string, sources: TaskSources, at: number): TaskUpsertOp[] {
  const current = polledTasks(sources);
  const changed = changedUpserts(view, retireMissing(view, current, at, sources.workflows !== undefined, sources.jobs !== undefined));
  return taskUpsertOps(sid, changed, view?.lastSeq ?? 0, at);
}
