/**
 * Lane UX-S6b, the hook into lane UX-S4: a Task verb that has a viewer
 * opens it (`VerbPort.view`), and a job's `logs` reaches the port instead of
 * entering a Thread a job does not have. Each test fails on the code before
 * the hook (run-verb without `view`, side.ts entering every `logs`).
 */

import { describe, expect, test } from "bun:test";
import { sectionRows, taskSections } from "../../../r4-console-core/src/tasks/index";
import type { ViewState } from "../../../r4-console-core/src/view/index";
import { rowKey } from "../../src/shell2/tasks/row-key";
import { NO_DAG, type VerbPort, runVerb } from "../../src/shell2/tasks/run-verb";
import { type SideState, hasJobLog, initialSide, openSide, sideKey } from "../../src/shell2/tasks/side";
import { NOW, fold, paperReview } from "../shell2-tasks/fixtures";

function port(viewAnswer: boolean) {
  const calls: string[] = [];
  const p: VerbPort = {
    request: () => Promise.resolve({}),
    toast: (text) => calls.push(`toast ${text}`),
    copy: (text) => calls.push(`copy ${text}`),
    enter: (taskId) => calls.push(`enter ${taskId}`),
    view: (view, taskId) => {
      calls.push(`view ${view} ${taskId}`);
      return viewAnswer;
    },
  };
  return { p, calls };
}

describe("runVerb with a viewer port", () => {
  test("a viewer that opens takes the verb: no toast, no Thread", () => {
    const { p, calls } = port(true);
    runVerb({ kind: "view", view: "dag", taskId: "workflow:r1" }, p);
    runVerb({ kind: "view", view: "logs", taskId: "job:7" }, p);
    expect(calls).toEqual(["view dag workflow:r1", "view logs job:7"]);
  });

  test("a viewer that refuses: logs enters the Thread, the DAG says there is none", () => {
    const { p, calls } = port(false);
    runVerb({ kind: "view", view: "logs", taskId: "role:x" }, p);
    runVerb({ kind: "view", view: "dag", taskId: "teamup:t" }, p);
    expect(calls).toEqual(["view logs role:x", "enter role:x", "view dag teamup:t", `toast ${NO_DAG}`]);
  });
});

function rowsOf(state: ViewState) {
  return sectionRows(taskSections(state, { now: NOW, focusSid: "s1" }));
}

function menuOn(state: ViewState, taskId: string): SideState {
  const key = rowsOf(state).map(rowKey).find((k) => k.endsWith(taskId));
  if (key === undefined) throw new Error(`no row of ${taskId}`);
  const side = openSide(initialSide());
  const ctx = { state, sid: "s1", rows: rowsOf(state), page: 5 };
  return sideKey({ ...side, list: { ...side.list, cursor: key } }, ".", ctx).side;
}

describe("the logs verb of a job", () => {
  test("hasJobLog: a job, a run, or a step with a job id or a run", () => {
    expect(hasJobLog({ kind: "job" })).toBe(true);
    expect(hasJobLog({ kind: "step", external: { jobId: "9" } })).toBe(true);
    // 2026-12-25: a run's log and one step's log are viewers too.
    expect(hasJobLog({ kind: "workflow" })).toBe(true);
    expect(hasJobLog({ kind: "step", parentId: "workflow:fx-run-1" })).toBe(true);
    expect(hasJobLog({ kind: "step" })).toBe(false);
    expect(hasJobLog({ kind: "role", external: { jobId: "9" } })).toBe(false);
  });

  test("a job of this session runs the verb (the viewer's), it does not enter a Thread", () => {
    const state = fold(paperReview());
    const menu = menuOn(state, "job:468124");
    const logs = menu.menu?.items.find((item) => item.id === "logs");
    expect(logs).toBeDefined();
    const result = sideKey(menu, logs!.key, { state, sid: "s1", rows: rowsOf(state), page: 5 });
    expect(result.action).toEqual({ kind: "run", command: { kind: "view", view: "logs", taskId: "job:468124" } });
    expect(result.side.path.taskIds).toEqual([]);
  });
});
