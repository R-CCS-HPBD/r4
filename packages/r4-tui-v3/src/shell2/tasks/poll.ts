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
  type LoopSource,
  type TaskSources,
  type TaskUpsert,
  type TeamSource,
  type WorkflowSource,
  changedUpserts,
  projectLoop,
  projectTasks,
  projectTeam,
  projectWorkflow,
  taskEnded,
  taskIds,
  taskUpsertOps,
} from "../../../../r4-console-core/src/tasks/index";
import type { SessionView, TaskUpsertOp } from "../../../../r4-console-core/src/view/index";
import { POLL_DETAIL_MAX, POLL_TIMEOUT_MS, type PollRequest } from "./types";

type Rec = Record<string, unknown>;
type RowOf<T> = T extends readonly (infer R)[] ? R : never;
type SourceRows = TeamSource | LoopSource | WorkflowSource;
type SourceKey = "teams" | "loops" | "workflows";
type IdKey = "session_id" | "loop_id" | "execution_id";

function request(method: string, params: Readonly<Record<string, string>> = {}): PollRequest {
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
  return rows
    .filter((row): row is Rec => isRec(row) && hasId(row, idKey))
    .map((row) => ({ ...old.get(row[idKey] as string), ...row }) as T);
}

function mergeRow<T extends SourceRows>(oldRows: readonly T[] | undefined, row: T, idKey: IdKey): T[] {
  const id = idOf(row, idKey);
  const found = (oldRows ?? []).some((old) => idOf(old, idKey) === id);
  if (!found) return [...(oldRows ?? []), row];
  return (oldRows ?? []).map((old) => (idOf(old, idKey) === id ? { ...old, ...row } : old));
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

const FOLDERS: Readonly<Record<string, (sources: TaskSources, result: Rec) => TaskSources>> = {
  "teamup.list": (sources, result) => foldList(sources, "teams", "sessions", "session_id", result),
  "loops.list": (sources, result) => foldList(sources, "loops", "loops", "loop_id", result),
  "teamup.status": (sources, result) => foldRow(sources, "teams", "session_id", result),
  "loops.status": (sources, result) => foldRow(sources, "loops", "loop_id", result),
  "workflow.detail": foldWorkflow,
};

/** The first fetch on launch, and the start of every poll:
 * `teamup.list` and `loops.list`, in that order, each with `params: {}` and
 * `timeoutMs: POLL_TIMEOUT_MS`. (No RPC lists workflow runs: a run enters
 * the sources when a `workflow.detail` reply is folded.) */
export function listRequests(): PollRequest[] {
  return [request("teamup.list"), request("loops.list")];
}

/**
 * The detail requests of one poll: one per row whose root Task has not
 * ended, at most `POLL_DETAIL_MAX` per kind (the first ones in the order of
 * the sources), teams first, then loops, then workflow runs:
 *
 * | Kind | Live when | Request |
 * |---|---|---|
 * | team | the Task `taskIds.teamup(session_id)` of `projectTeam(team)` has a state for which `taskEnded` is false | `teamup.status { session_id }` |
 * | loop | the Task `taskIds.loop(loop_id)` of `projectLoop(loop)` likewise | `loops.status { loop_id }` |
 * | workflow run | the Task `taskIds.workflow(execution_id)` of `projectWorkflow(run)` likewise | `workflow.detail { execution_id }` |
 *
 * Every request has `timeoutMs: POLL_TIMEOUT_MS`. Agents and jobs of the
 * sources are ignored.
 */
export function detailRequests(sources: TaskSources): PollRequest[] {
  return [
    ...detailOf(sources.teams, "teamup.status", "session_id", projectTeam, taskIds.teamup),
    ...detailOf(sources.loops, "loops.status", "loop_id", projectLoop, taskIds.loop),
    ...detailOf(sources.workflows, "workflow.detail", "execution_id", projectWorkflow, taskIds.workflow),
  ];
}

/**
 * `sources` with the reply to `request` folded in. Never changes its
 * arguments. Returns the SAME `sources` object when the method is not one
 * of the five below, when `result` is not a plain object, or when the
 * reply lacks what its row says.
 *
 * | Method | Reply | Effect |
 * |---|---|---|
 * | `teamup.list` | `{ sessions: row[] }` | `teams` becomes the reply's rows, in the reply's order. A row is kept only when it is an object with a non-empty string `session_id`. Each row is merged over the row the sources had for the same `session_id` (`{ ...old, ...row }`), so `agents` of an earlier status stays. A team the reply no longer lists is dropped. `sessions` not an array: unchanged. |
 * | `loops.list` | `{ loops: row[] }` | The same for `loops`, keyed by `loop_id` (so `recent_iterations`, `started_at`, `completed_at` of an earlier status stay). |
 * | `teamup.status` | a team row with `session_id` | Merged over the team with that `session_id` in place (`{ ...old, ...result }`), or appended when there is none. No non-empty string `session_id`: unchanged. |
 * | `loops.status` | a loop row with `loop_id` | The same for `loops`. |
 * | `workflow.detail` | `{ execution: run }` | `execution` merged over the run with the same `execution_id` in `workflows`, or appended. `execution` not an object, or without a non-empty string `execution_id`: unchanged. |
 *
 * `agents` and `jobs` are never touched.
 */
export function foldReply(sources: TaskSources, request: Pick<PollRequest, "method">, result: unknown): TaskSources {
  if (!Object.hasOwn(FOLDERS, request.method) || !isRec(result)) return sources;
  return FOLDERS[request.method]!(sources, result);
}

/**
 * The `task.upsert` ops that bring session `sid` up to `sources`:
 * `taskUpsertOps(sid, changed, after, at)` where `changed` is
 * `changedUpserts(view, projectTasks({ teams, loops, workflows }))` (the
 * agents and jobs of the sources are left out) and `after` is
 * `view.lastSeq`, or 0 without a view. A poll that changes nothing gives
 * `[]`.
 */
export function pollOps(view: SessionView | undefined, sid: string, sources: TaskSources, at: number): TaskUpsertOp[] {
  const { teams, loops, workflows } = sources;
  const changed = changedUpserts(view, projectTasks({ teams, loops, workflows }));
  return taskUpsertOps(sid, changed, view?.lastSeq ?? 0, at);
}
