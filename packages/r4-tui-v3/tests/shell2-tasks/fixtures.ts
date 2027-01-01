/**
 * Fixtures of the lane UX-S4 tests: the background-work scenario of plan
 * section 2.3 [80-D] (the core's own test builders), and a finished run
 * the core has folded.
 *
 * The scenario at `NOW`, focus on `s1`, as `sectionRows` lists it:
 *
 * | # | Section | Row | Depth |
 * |---|---|---|---|
 * | 0 | needs | Ask `a1` of `role:reviewer` | 0 |
 * | 1 | running | `teamup:paper-review` | 0 |
 * | 2 | running | `role:experiment` | 1 |
 * | 3 | running | `job:468124` | 2 |
 * | 4 | running | `role:writer` | 1 |
 * | 5 | running | `loop:tune-lr` | 0 |
 * | 6 | running | `workflow:video-ai` (session `s2`) | 0 |
 * | 7 | done | `plan:s1` | 0 |
 * | 8 | done | `role:literature` | 1 |
 */

import { Log, MIN, NOW, SEC, fold, mouse, paperReview, viewOf } from "../../../r4-console-core/tests/tasks/helpers";
import { type TaskRowRef, type TaskSections, type TreeRowRef, sectionRows, taskSections } from "../../../r4-console-core/src/tasks/index";
import type { SessionView, ViewState } from "../../../r4-console-core/src/view/index";

export { Log, MIN, NOW, SEC, fold, mouse, paperReview, viewOf };

export const TEAM = "teamup:paper-review";
export const OLD_RUN = "workflow:old";

/** Sessions `s1` (the team-up, the loop, the plan) and `s2` ("mouse"). */
export function scenario(): ViewState {
  return fold(paperReview(), mouse());
}

export function sectionsOf(state: ViewState, filter?: string): TaskSections {
  return taskSections(state, { now: NOW, focusSid: "s1", filter });
}

export function rowsOf(state: ViewState, filter?: string): TaskRowRef[] {
  return sectionRows(sectionsOf(state, filter));
}

export function view(state: ViewState, sid = "s1"): SessionView {
  return viewOf(state, sid);
}

/** The ids of rows: the Ask id under Needs you, the Task id elsewhere. */
export function ids(rows: readonly TaskRowRef[]): string[] {
  return rows.map((ref) => (ref.section === "needs" ? (ref.ask?.id ?? ref.node?.task.id ?? "") : ref.node.task.id));
}

export function treeRow(rows: readonly TaskRowRef[], taskId: string): TreeRowRef {
  const ref = rows.find((row) => row.section !== "needs" && row.node.task.id === taskId);
  if (!ref || ref.section === "needs") throw new Error(`no row of ${taskId}`);
  return ref;
}

/** Session `s1` with one run that ended five minutes ago (the core folds it:
 * one Done row, `(+3)`) with three steps, the second of which has a job;
 * and one run that still goes, with two steps. */
export function runsLog(): Log {
  const start = NOW - 20 * MIN;
  const end = NOW - 5 * MIN;
  const step = (run: string, name: string, fields: Record<string, unknown>): Record<string, unknown> => ({
    id: `step:${run}:${name}`,
    parentId: `workflow:${run}`,
    kind: "step",
    title: name,
    ...fields,
  });
  const ended = { state: "done", startedAt: start, endedAt: end };
  return new Log("s1")
    .task({ id: OLD_RUN, kind: "workflow", title: "old", ...ended, external: { runId: "old" } })
    .task(step("old", "fetch", ended))
    .task(step("old", "train", ended))
    .task({ id: "job:77", parentId: "step:old:train", kind: "job", title: "77", ...ended, external: { jobId: "77" } })
    .task(step("old", "report", ended))
    .task({ id: "workflow:new", kind: "workflow", title: "new", state: "running", startedAt: NOW - 2 * MIN, external: { runId: "new" } })
    .task(step("new", "fetch", { state: "done", startedAt: NOW - 2 * MIN, endedAt: NOW - MIN }))
    .task(step("new", "train", { state: "running", startedAt: NOW - MIN }));
}

export function runsState(): ViewState {
  return fold(runsLog());
}
