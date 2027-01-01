/**
 * The project scope of the Tasks list (audits WJ-13, WORK-1, keys C25,
 * 2026-12-25): work of another project is left out of the list, the list
 * says so and how much, and the filter word `all:` brings it back (the
 * classic Work pane's `A`). Pure.
 *
 * A Task has no project field in the view contract, so what the server said
 * about a row is kept beside the Tasks (`TaskOrigins`, held by the runtime).
 *
 * | Source | Its project | Scoped here |
 * |---|---|---|
 * | `teamup.list` | `project_id` (null on an old record) | yes |
 * | `loops.list` | `project_id` | yes |
 * | `team.runs` | `project_id` (absent on an old record) | yes |
 * | `workflow.executions.list` | none on a row; the server answers for the session's project | no |
 * | `jobs.durable.list` | the project it was asked for: the session's | no |
 * | sub-agents, the plan of record | the session's own work | no |
 *
 * So `all:` cannot bring back the runs and jobs of another project: the
 * server does not list them. The list says that too.
 *
 * Always listed, whatever its project: a row whose project is unknown, work
 * this console or session started (its events came over this bridge, or the
 * loop names the session), and work that waits for the user (an open Ask,
 * or a row in state `waiting`) with everything above and below it.
 */

import { type TaskRowRef, type TaskSections, type TaskSources, type TreeRowRef, taskIds } from "../../../../r4-console-core/src/tasks/index";
import { type ViewState, sessionView } from "../../../../r4-console-core/src/view/index";
import { tableGet } from "../../../../r4-console-core/src/view/state";

export interface TaskOrigin {
  /** The project the server named; never "". */
  project: string;
  /** This console or a session of it started the work. */
  own: boolean;
}

/** Root Task id → where its work belongs. No entry: not known. */
export type TaskOrigins = ReadonlyMap<string, TaskOrigin>;

export interface TaskScope {
  /** The session's project; "" when it has none (nothing is left out). */
  project: string;
  origins: TaskOrigins;
}

/** What the list says about its scope. */
export interface ScopeNote {
  all: boolean;
  /** Pieces of work left out (a team-up with its roles is one). */
  hidden: number;
}

/** The filter word that lists every project. */
export const ALL_WORD = "all:";
const ALL = /(^|\s)all:/iu;

/** The typed filter without the scope word, and whether it was there. */
export function splitScope(filter: string): { all: boolean; words: string } {
  if (!ALL.test(filter)) return { all: false, words: filter };
  return { all: true, words: filter.replace(ALL, "$1").trim() };
}

// ── what the server said ────────────────────────────────────────────────────

interface Said {
  id: string;
  project: unknown;
  own: boolean;
}

function said(sources: TaskSources, sid: string): Said[] {
  const { teams = [], loops = [], plans = [] } = sources;
  return [
    ...teams.map((team) => ({ id: taskIds.teamup(team.session_id), project: team.project_id, own: team.fromEvents !== undefined })),
    ...loops.map((loop) => ({ id: taskIds.loop(loop.loop_id), project: loop.project_id, own: startedBy(loop) === sid })),
    ...plans.map((run) => ({ id: taskIds.teamRun(run.run_id), project: run.project_id, own: run.live === true || run.fromEvents !== undefined })),
  ];
}

/** `loops.list` names the console session that started a loop. */
function startedBy(loop: object): string | undefined {
  const session = (loop as { companion_session_id?: unknown }).companion_session_id;
  return typeof session === "string" && session !== "" ? session : undefined;
}

/** `origins` with what `sources` say, read for session `sid`; the same map
 * when nothing is new. A Task once known as this console's stays so: the
 * sources are dropped when the project changes, the work is not. */
export function noteOrigins(origins: TaskOrigins, sources: TaskSources, sid: string): TaskOrigins {
  let next: Map<string, TaskOrigin> | undefined;
  for (const { id, project, own } of said(sources, sid)) {
    if (typeof project !== "string" || project === "") continue;
    const old = origins.get(id);
    const now = { project, own: own || old?.own === true };
    if (old?.project === now.project && old.own === now.own) continue;
    next ??= new Map(origins);
    next.set(id, now);
  }
  return next ?? origins;
}

// ── the list ────────────────────────────────────────────────────────────────

/** Task `taskId` and the Tasks above it, nearest first. */
export function lineage(state: ViewState, sid: string, taskId: string): string[] {
  const tasks = sessionView(state, sid)?.tasks;
  const ids: string[] = [];
  for (let id: string | undefined = taskId; id !== undefined && !ids.includes(id); id = tasks && tableGet(tasks, id)?.parentId) ids.push(id);
  return ids;
}

/** The root a row belongs to when that root is another project's work, else
 * undefined. */
export function foreignRoot(scope: TaskScope, state: ViewState, sid: string, taskId: string): string | undefined {
  if (scope.project === "") return undefined;
  const id = lineage(state, sid, taskId).find((one) => scope.origins.has(one));
  const origin = id === undefined ? undefined : scope.origins.get(id);
  return origin === undefined || origin.own || origin.project === scope.project ? undefined : id;
}

function waits(ref: TaskRowRef): boolean {
  return ref.section === "needs" || ref.node.task.state === "waiting" || ref.node.asksBelow > 0;
}

/** Ended subtrees among `gone` (`TaskSections.counts.done` counts those):
 * the rows whose parent is not a Done row itself. */
function doneHeads(gone: readonly TreeRowRef[]): number {
  const ids = new Set(gone.map((ref) => `${ref.sid} ${ref.node.task.id}`));
  return gone.filter((ref) => !ids.has(`${ref.sid} ${ref.node.task.parentId ?? ""}`)).length;
}

/** `sections` without the work of other projects, and how many pieces of
 * work that left out. Needs you is never touched. */
export function applyScope(sections: TaskSections, scope: TaskScope, state: ViewState): { sections: TaskSections; hidden: number } {
  const rootOf = (ref: TaskRowRef): string | undefined => {
    const root = ref.node && foreignRoot(scope, state, ref.sid, ref.node.task.id);
    return root === undefined ? undefined : `${ref.sid} ${root}`;
  };
  const rows = [...sections.needs, ...sections.running, ...sections.done];
  const waiting = new Set(rows.filter(waits).map(rootOf));
  const roots = new Set<string>();
  const hides = (ref: TreeRowRef): boolean => {
    const root = rootOf(ref);
    if (root === undefined || waiting.has(root)) return false;
    roots.add(root);
    return true;
  };
  const running = sections.running.filter(hides);
  const done = sections.done.filter(hides);
  if (roots.size === 0) return { sections, hidden: 0 };
  const gone = new Set<TreeRowRef>([...running, ...done]);
  const counts = {
    ...sections.counts,
    running: sections.counts.running - running.filter((ref) => ref.depth === 0).length,
    done: sections.counts.done - doneHeads(done),
  };
  const kept = (ref: TreeRowRef): boolean => !gone.has(ref);
  return { sections: { ...sections, running: sections.running.filter(kept), done: sections.done.filter(kept), counts }, hidden: roots.size };
}

// ── the words ───────────────────────────────────────────────────────────────

export const ALL_LIMIT = "runs and jobs: this project only";

export function scopeWords(note: ScopeNote): string {
  return note.all ? "all projects" : "this project";
}

/** What stands under the scope: how much is left out and how to see it, or
 * what `all:` cannot show; "" when there is nothing to say. */
export function scopeHint(note: ScopeNote): string {
  if (note.all) return ALL_LIMIT;
  return note.hidden === 0 ? "" : `${note.hidden} from other projects: type ${ALL_WORD}`;
}
