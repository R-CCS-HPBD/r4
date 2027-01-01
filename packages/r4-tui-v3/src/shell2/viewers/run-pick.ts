/**
 * Which run `/workflow graph [id|latest|prefix]` opens (shell2 parity D3,
 * D4; 2026-12-04). Pure: the workflow Tasks of the session in, a choice out.
 *
 * The classic rules (`src/commands/workflow-graph.ts`,
 * `src/lib/workflow-graph-open.ts`): no id or `latest` is the newest live
 * run, else the newest run of any state, else a hint; an id is a tracked run
 * by its exact id, else by a unique prefix; a prefix of several runs names
 * them; an id this session never tracked is read once as typed.
 */

import { taskEnded } from "../../../../r4-console-core/src/tasks/index";
import { type SessionView, tableGet } from "../../../../r4-console-core/src/view/index";
import type { Task } from "../../../../r4-console-core/src/view/index";

/** The hint when no run is tracked. Until 2026-12-24 it was the classic
 * shell's, word for word (`/work lists workflows (t triggers one)`): in
 * the next shell `/work` opens Tasks, which lists no workflow, and there is
 * no `t`. It names what works here (2026-12-30: `/workflows`, the one
 * name of that list). */
export const NO_EXECUTIONS_MESSAGE = "no workflow run in this session yet: /workflows lists them, /run <name> starts one";
/** Alt+W (or `/workflow graph` with no id) when no run is live: the newest
 * run opens, and the toast says it is not a live one (WJ-20; the classic
 * key opened a running run only). */
export const NOT_LIVE_NOTE = "no run is live: this is the latest one, and it has ended";

/** At most this many candidates are named for an ambiguous prefix. */
export const AMBIGUOUS_SHOWN = 5;

export type RunPick = { id: string; title?: string; note?: string } | { toast: string };

interface TrackedRun {
  id: string;
  title: string;
  live: boolean;
  startedAt: number;
}

function runIdOf(task: Task): string {
  if (task.external?.runId) return task.external.runId;
  const colon = task.id.indexOf(":");
  return colon < 0 ? task.id : task.id.slice(colon + 1);
}

/** The session's workflow runs, as the Tasks list has them. */
export function trackedRuns(view: SessionView): TrackedRun[] {
  const runs: TrackedRun[] = [];
  for (const id of view.tasks.order) {
    const task = tableGet(view.tasks, id);
    if (task?.kind !== "workflow") continue;
    runs.push({ id: runIdOf(task), title: task.title, live: !taskEnded(task.state), startedAt: task.startedAt ?? 0 });
  }
  return runs;
}

function newest(runs: readonly TrackedRun[]): TrackedRun | undefined {
  return runs.reduce<TrackedRun | undefined>((best, run) => (best === undefined || run.startedAt > best.startedAt ? run : best), undefined);
}

function latest(runs: readonly TrackedRun[]): RunPick {
  const run = newest(runs.filter((one) => one.live)) ?? newest(runs);
  if (run === undefined) return { toast: NO_EXECUTIONS_MESSAGE };
  return run.live ? { id: run.id, title: run.title } : { id: run.id, title: run.title, note: NOT_LIVE_NOTE };
}

function byPrefix(runs: readonly TrackedRun[], typed: string): RunPick {
  const exact = runs.find((run) => run.id === typed);
  if (exact) return { id: exact.id, title: exact.title };
  const hits = runs.filter((run) => run.id.startsWith(typed));
  const only = hits.length === 1 ? hits[0] : undefined;
  if (only) return { id: only.id, title: only.title };
  if (hits.length === 0) return { id: typed };
  const shown = hits.slice(0, AMBIGUOUS_SHOWN).map((run) => run.id.slice(0, 16));
  const more = hits.length > AMBIGUOUS_SHOWN ? `, +${hits.length - AMBIGUOUS_SHOWN} more` : "";
  return { toast: `ambiguous execution id ${typed}: ${shown.join(", ")}${more}` };
}

/** The run to open for what was typed (`""`, `latest`, an id or a prefix). */
export function pickRun(view: SessionView, typed: string): RunPick {
  const id = typed.trim();
  const runs = trackedRuns(view);
  if (id === "" || id.toLowerCase() === "latest") return latest(runs);
  return byPrefix(runs, id);
}
