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
  PLAN_AGENT_PREFIX,
  PLAN_STEP_PREFIX,
  changedUpserts,
  projectJob,
  projectLoop,
  projectPlanRun,
  projectRecord,
  projectTasks,
  projectTeam,
  projectWorkflow,
  taskEnded,
  taskIds,
  taskUpsertOps,
} from "../../../../r4-console-core/src/tasks/index";
import { type SessionView, type TaskUpsertOp, tableGet } from "../../../../r4-console-core/src/view/index";
import { isSessionJobRow } from "./session-job";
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

/** `rows` with those `focus` names first, in its order; the rest as they
 * were. (2026-12-25, audit WJ-22: with more live rows than
 * `POLL_DETAIL_MAX` the row on screen could be one never read.) */
function focusFirst<T>(rows: readonly T[], idOfRow: (row: T) => string, focus: readonly string[]): T[] {
  const rank = new Map(focus.map((id, index) => [id, index]));
  const at = (row: T): number => rank.get(idOfRow(row)) ?? focus.length;
  return [...rows].sort((a, b) => at(a) - at(b));
}

function detailOf<T extends SourceRows>(
  rows: readonly T[] | undefined,
  method: string,
  idKey: IdKey,
  project: (row: T) => TaskUpsert[],
  rootId: (id: string) => string,
  focus: readonly string[],
): PollRequest[] {
  const live = (rows ?? []).filter((row) => liveRoot(rootId(idOf(row, idKey)), project(row)));
  return focusFirst(live, (row) => rootId(idOf(row, idKey)), focus)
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
 * `{job}` after the session-local job manager misses. The job manager's own
 * row is left out: until 2026-12-31 it became a Task whose `stop` sent the
 * durable `/job cancel` and stopped nothing. */
function foldDurableJob(sources: TaskSources, result: Rec): TaskSources {
  // 2026-12-31: a job of this session is not a Task (`session-job.ts`).
  if (!isRec(result.job) || isSessionJobRow(result.job)) return sources;
  const job = jobSource(result.job);
  return job ? { ...sources, jobs: mergeJob(sources.jobs, job) } : sources;
}

/** One `team.runs` row that is a plan or spec run: a team-up (`kind: "team"`)
 * is `teamup.list`'s, as in the classic store (`stores/teams.ts`). */
function planRow(row: unknown): TeamRunSource | undefined {
  if (!isRec(row) || row.kind === "team") return undefined;
  return typeof row.run_id === "string" && row.run_id !== "" ? (row as unknown as TeamRunSource) : undefined;
}

/** A run the events named may miss this many lists in a row before it is
 * dropped: `plan_started` reaches the console before `team.runs` has the
 * run, and a row dropped at once would read `no longer listed`. */
export const PLAN_UNLISTED_MAX = 2;

/** The runs the events named that this list lacks, each with one more miss. */
function unlistedPlans(old: readonly TeamRunSource[] | undefined, listed: ReadonlyMap<string, TeamRunSource>): TeamRunSource[] {
  return (old ?? []).flatMap((run) => {
    const seen = run.fromEvents;
    const misses = (seen?.unlisted ?? 0) + 1;
    if (listed.has(run.run_id) || seen === undefined || misses > PLAN_UNLISTED_MAX) return [];
    return [{ ...run, fromEvents: { ...seen, unlisted: misses } }];
  });
}

/** A listed row with what the events said about the run (2026-12-24, audit
 * PRUN-2: the agents of a run are in no reply). */
function withEvents(row: TeamRunSource, old: TeamRunSource | undefined): TeamRunSource {
  const seen = old?.fromEvents;
  return seen === undefined ? row : { ...row, fromEvents: { ...seen, unlisted: 0 } };
}

/** Fold `team.runs` (ADR-092, shell2 parity G8 2026-12-04): the rows replace
 * the plan runs; `runs` not an array leaves them. */
function foldPlans(sources: TaskSources, result: Rec): TaskSources {
  if (!Array.isArray(result.runs)) return sources;
  const old = new Map((sources.plans ?? []).map((run) => [run.run_id, run]));
  const plans = new Map<string, TeamRunSource>();
  for (const row of result.runs) {
    const plan = planRow(row);
    if (plan && !plans.has(plan.run_id)) plans.set(plan.run_id, withEvents(plan, old.get(plan.run_id)));
  }
  return { ...sources, plans: [...plans.values(), ...unlistedPlans(sources.plans, plans)] };
}

/** What `research_loop.status` adds to a loop (2026-12-24, audit LOOP-2:
 * `loops.status` has no iterations and no tracks, so a loop never had a
 * child row). A null is "not said", never a value. */
const LOOP_DETAIL_KEYS = ["status", "phase", "research_goal", "current_iteration", "max_iterations", "project_id", "tracks", "max_tracks", "recent_iterations"] as const;

function foldLoopDetail(sources: TaskSources, result: Rec): TaskSources {
  if (result.found === false || !hasId(result, "loop_id")) return sources;
  const row: Rec = { loop_id: result.loop_id };
  for (const key of LOOP_DETAIL_KEYS) {
    if (result[key] !== null && result[key] !== undefined) row[key] = result[key];
  }
  const known = (sources.loops ?? []).some((loop) => loop.loop_id === result.loop_id);
  // A loop nobody listed needs a status to be a row at all.
  if (!known && typeof row.status !== "string") return sources;
  return { ...sources, loops: mergeRow(sources.loops, row as unknown as LoopSource, "loop_id") };
}

/** `get_session_plan` (2026-12-24, audit TODO-2): the steps that have an
 * id become `record`. The same steps as before change nothing, so a read
 * after every turn does not redraw. A reply without `steps` is not a plan. */
function foldRecord(sources: TaskSources, result: Rec): TaskSources {
  if (!Array.isArray(result.steps)) return sources;
  const record = result.steps.filter((step): step is Rec & { id: string } => isRec(step) && typeof step.id === "string" && step.id !== "");
  if (sources.record !== undefined && JSON.stringify(sources.record) === JSON.stringify(record)) return sources;
  return { ...sources, record };
}

const FOLDERS: Readonly<Record<string, (sources: TaskSources, result: Rec) => TaskSources>> = {
  "team.runs": foldPlans,
  "teamup.list": (sources, result) => foldList(sources, "teams", "sessions", "session_id", result),
  "loops.list": (sources, result) => foldList(sources, "loops", "loops", "loop_id", result),
  "teamup.status": (sources, result) => foldRow(sources, "teams", "session_id", result),
  "loops.status": (sources, result) => foldRow(sources, "loops", "loop_id", result),
  "research_loop.status": foldLoopDetail,
  "workflow.executions.list": foldWorkflowExecutions,
  "jobs.durable.list": foldDurableJobs,
  "workflow.detail": foldWorkflow,
  "get_job": foldDurableJob,
  get_session_plan: foldRecord,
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
 * ended, at most `POLL_DETAIL_MAX` per kind (those `focus` names first,
 * `side.ts` `pollFocus`, then the order of the sources), teams first, then loops, workflow runs and durable jobs:
 *
 * | Kind | Live when | Request |
 * |---|---|---|
 * | team | the Task `taskIds.teamup(session_id)` of `projectTeam(team)` has a state for which `taskEnded` is false | `teamup.status { session_id }` |
 * | loop | the Task `taskIds.loop(loop_id)` of `projectLoop(loop)` likewise | `loops.status { loop_id }`, then `research_loop.status { loop_id }` for the same loops (its iterations and tracks, 2026-12-24) |
 * | workflow run | the Task `taskIds.workflow(execution_id)` of `projectWorkflow(run)` likewise | `workflow.detail { execution_id }` |
 * | durable job | the Task of `projectJob(job)` likewise | `get_job { job_id }` |
 *
 * Every request has `timeoutMs: POLL_TIMEOUT_MS`. Agents of the sources are
 * ignored. `get_job` is an existing bridge RPC with a durable-job fallback.
 */
function jobDetails(rows: readonly JobSource[] | undefined, focus: readonly string[]): PollRequest[] {
  const live = (rows ?? []).filter((job) => !taskEnded(projectJob(job).state ?? "stopped"));
  return focusFirst(live, (job) => taskIds.job(job.id), focus)
    .slice(0, POLL_DETAIL_MAX)
    .map((job) => request("get_job", { job_id: job.id }));
}

export function detailRequests(sources: TaskSources, focus: readonly string[] = []): PollRequest[] {
  return [
    ...detailOf(sources.teams, "teamup.status", "session_id", projectTeam, taskIds.teamup, focus),
    ...detailOf(sources.loops, "loops.status", "loop_id", projectLoop, taskIds.loop, focus),
    ...detailOf(sources.loops, "research_loop.status", "loop_id", projectLoop, taskIds.loop, focus),
    ...detailOf(sources.workflows, "workflow.detail", "execution_id", projectWorkflow, taskIds.workflow, focus),
    ...jobDetails(sources.jobs, focus),
  ];
}

const POLLED_KINDS = new Set(["teamup", "role", "loop", "iteration"]);

/** Whether the poll owns `task`: its kind, or an agent of a plan run (an
 * `agent` Task the wire projection does not make, 2026-12-24). */
function polled(task: { kind: string; id: string }, kinds: ReadonlySet<string>): boolean {
  if (task.id.startsWith(PLAN_STEP_PREFIX)) return kinds.has(PLAN_STEP_PREFIX);
  return kinds.has(task.kind) || task.id.startsWith(PLAN_AGENT_PREFIX);
}

/** Mark work retired only by an owner list that actually completed. An
 * unrelated old wire workflow/job must not be stopped by a team/loop poll or
 * by an owner verb that has never returned a usable terminal page. */
function retireMissing(
  view: SessionView | undefined,
  current: readonly TaskUpsert[],
  at: number,
  includeWorkflows: boolean,
  includeJobs: boolean,
  includeRecord = false,
): TaskUpsert[] {
  if (!view) return [...current];
  const kinds = new Set(POLLED_KINDS);
  if (includeWorkflows) kinds.add("workflow").add("step");
  if (includeJobs) kinds.add("job");
  // A step taken out of the plan of record, once the plan was read.
  if (includeRecord) kinds.add(PLAN_STEP_PREFIX);
  const present = new Set(current.map((task) => task.id));
  const retired = view.tasks.order.flatMap((id) => {
    const task = tableGet(view.tasks, id);
    if (!task || !polled(task, kinds) || present.has(id) || taskEnded(task.state)) return [];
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

function polledTasks(sources: TaskSources, sid: string): TaskUpsert[] {
  const { teams, loops, workflows, jobs } = sources;
  const parents = jobParents(workflows);
  const jobTasks = (jobs ?? []).map((job) => projectJob(job, parents.get(job.id)));
  const planTasks = (sources.plans ?? []).flatMap(projectPlanRun);
  // The plan of record first: it is the first row of the session's tree.
  return [...projectRecord(sid, sources.record ?? []), ...projectTasks({ teams, loops, workflows }), ...jobTasks, ...planTasks];
}

/**
 * `sources` with the reply to `request` folded in. Never changes its
 * arguments. Returns the SAME `sources` object when the method is not one
 * of the ten below, when `result` is not a plain object, or when the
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
 * | `get_job` | `{ job: row }` | The durable job is normalized and merged by `job_id`/`id`. Invalid or id-less rows are unchanged, and so is the row of a job the agent started in this session (`session-job.ts`, 2026-12-31): it is not a Task. |
 * | `team.runs` | `{ runs: row[] }` | `plans` becomes the rows with a non-empty string `run_id` whose `kind` is not `team` (a team-up is `teamup.list`'s), the first of a repeated id. Each is a `teamup` Task `teamrun:<run_id>` with `external.runId` (2026-12-04, G8). A row keeps what the `team_event` lines said about its run (`fromEvents`); a run only the events named stays for `PLAN_UNLISTED_MAX` lists (2026-12-24). `runs` not an array: unchanged. |
 * | `research_loop.status` | a loop detail with `loop_id` | Its non-null `status`, `phase`, goal, iteration counts, `tracks`, `max_tracks` and `recent_iterations` merged over the loop with that id; appended only when it has a `status`. `found: false`: unchanged (2026-12-24). |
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
  const current = polledTasks(sources, sid);
  const changed = changedUpserts(view, retireMissing(view, current, at, sources.workflows !== undefined, sources.jobs !== undefined, sources.record !== undefined));
  return taskUpsertOps(sid, changed, view?.lastSeq ?? 0, at);
}
