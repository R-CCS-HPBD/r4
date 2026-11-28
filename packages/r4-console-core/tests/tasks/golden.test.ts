/**
 * Text goldens of the Tasks list (lane UX-T1 acceptance): renderer
 * independent, frozen clock and spinner, shared with the web tests.
 *
 * - a team-up with 4 children at the drawer width and at 80, 120 and 180;
 * - two busy sessions keep separate counts;
 * - a 200-node tree, nothing capped;
 * - ancestor badges on every level of a deep chain;
 * - the ASCII set;
 * - the tree projected from the recorded team-up and workflow (`fx-work`).
 *
 * Refresh: `UPDATE_GOLDEN=1 bun test tests/tasks/golden.test.ts`, then read
 * the diff.
 */

import { describe, expect, test } from "bun:test";

import { displayWidth } from "../../src/lib/markdown-wrap";
import { attentionLabel, flattenNodes, projectLoop, projectWorkflow, renderTaskLines, sessionAttention, taskTree } from "../../src/tasks";
import { Log, MIN, NOW, SEC, T0, expectGolden, fold, job, mouse, paperReview, viewOf } from "./helpers";
import { fxWorkLog } from "./recording";

const WIDTHS = [40, 80, 120, 180];

function lines(state: ReturnType<typeof fold>, width: number, extra: Record<string, unknown> = {}): string[] {
  return renderTaskLines(state, width, { now: NOW, focusSid: "s1", ...extra });
}

function expectFits(rows: readonly string[], width: number): void {
  for (const row of rows) expect(displayWidth(row)).toBeLessThanOrEqual(width);
}

/** Step `step` of a run: in the live run 11 are done, one runs, 12 wait. */
function shard(run: number, step: number, live: boolean, start: number): Record<string, unknown> {
  const at = start + step * 20 * SEC;
  const base = { id: `step:run-${run}:${step}`, parentId: `workflow:run-${run}`, kind: "step", title: `shard-${String(step).padStart(2, "0")}` };
  if (!live || step < 11) return { ...base, state: "done", startedAt: at, endedAt: at + 20 * SEC };
  return step === 11 ? { ...base, state: "running", startedAt: at } : { ...base, state: "queued" };
}

function sweep(run: number, live: boolean, start: number): Record<string, unknown> {
  const base = { id: `workflow:run-${run}`, kind: "workflow", title: `sweep-${run}`, startedAt: start };
  if (live) return { ...base, state: "running", progress: { n: 11, m: 24 } };
  return { ...base, state: "done", progress: { n: 24, m: 24 }, endedAt: start + 9 * MIN };
}

/** 200 Tasks: 8 workflow runs of 24 steps each (one run still going). */
function twoHundred(): Log {
  const log = new Log("s1");
  for (let run = 0; run < 8; run += 1) {
    const start = NOW - (run + 1) * 10 * MIN;
    log.task(sweep(run, run === 7, start));
    for (let step = 0; step < 24; step += 1) log.task(shard(run, step, run === 7, start));
  }
  return log;
}

/** A chain six deep: team-up › role › agent › workflow › step › job; the job asks. */
function chain(): Log {
  const kinds = ["teamup", "role", "agent", "workflow", "step", "job"];
  const log = new Log("s1");
  kinds.forEach((kind, depth) => {
    const parentId = depth === 0 ? undefined : `n${depth - 1}`;
    log.task({ id: `n${depth}`, parentId, kind, title: `${kind}-${depth}`, state: "running", startedAt: NOW - (10 - depth) * MIN });
  });
  return log.task(job("extra", "n1", { startedAt: NOW - 30 * SEC })).ask("deep", NOW - 5 * SEC, "n5", "overwrite the checkpoint?");
}

describe("goldens: a team-up with 4 children", () => {
  for (const width of WIDTHS) {
    test(`${width} columns`, () => {
      const rows = lines(fold(paperReview(), mouse()), width);
      expectFits(rows, width);
      expectGolden(`teamup-${width}`, rows);
    });
  }

  test("the focused row has the focus bar", () => {
    expectGolden("teamup-80-focus", lines(fold(paperReview(), mouse()), 80, { cursor: 2 }));
  });

  test("the ASCII set", () => {
    const rows = lines(fold(paperReview(), mouse()), 80, { ascii: true, cursor: 0 });
    // The activity text is the emitter's (`·`); every glyph of the row is ASCII.
    for (const row of rows) expect(row.replaceAll("·", "")).toMatch(/^[\x20-\x7e]*$/);
    expectGolden("teamup-80-ascii", rows);
  });
});

describe("goldens: two busy sessions", () => {
  test("each session keeps its own counts", () => {
    const state = fold(paperReview(), mouse());
    const counts = ["s1", "s2"].map((sid) => `${sid}: ${attentionLabel(sessionAttention(viewOf(state, sid)))}`);
    expect(counts).toEqual(["s1: 2 running · 1 needs you", "s2: 1 running"]);
    expectGolden("two-sessions-from-mouse-80", renderTaskLines(state, 80, { now: NOW, focusSid: "s2" }));
  });
});

describe("goldens: a 200-node tree", () => {
  test("every node is in the tree and every open row is printed", () => {
    const state = fold(twoHundred());
    const nodes = flattenNodes(taskTree(viewOf(state, "s1"), { now: NOW }));
    expect(nodes).toHaveLength(200);
    const rows = lines(state, 80);
    expectFits(rows, 80);
    // 7 ended runs folded to one row each; the live run and its 24 steps; two headers.
    expect(rows).toHaveLength(7 + 25 + 2);
    expectGolden("tree-200-80", rows);
  });

  test("before the 60 s fold all 200 rows are printed", () => {
    const rows = renderTaskLines(fold(twoHundred()), 120, { now: NOW, focusSid: "s1", foldAfterMs: 24 * 60 * MIN });
    expect(rows).toHaveLength(200 + 2);
    expectGolden("tree-200-open-120", rows);
  });
});

describe("goldens: ancestor badges", () => {
  for (const width of [40, 80]) {
    test(`an Ask six levels down marks every ancestor at ${width} columns`, () => {
      const rows = lines(fold(chain()), width);
      expectFits(rows, width);
      expectGolden(`ancestors-${width}`, rows);
    });
  }
});

describe("goldens: the recorded team-up and workflow", () => {
  test("fx-work projected at 80 columns", () => {
    const rows = renderTaskLines(fold(fxWorkLog()), 80, { now: T0 + 15 * MIN, focusSid: "fx-frozen" });
    expectGolden("fx-work-80", rows);
  });
});

/** Store rows through the projectors: a run that finished two hours ago, a
 * run that failed 30 s ago, a loop that finished an hour ago and a run the
 * store marked stale. Times are epoch seconds, as on the wire. */
function projectedLog(): Log {
  const t = (offsetSec: number) => T0 / 1000 + offsetSec;
  const done = { execution_id: "r1", workflow_name: "fit", status: "completed", started_at: t(0), finished_at: t(600), steps: ["fetch", "prep", "train"].map((name) => ({ name, status: "succeeded" })) };
  const failedSteps = [
    { name: "fetch", status: "succeeded", started_at: t(7000), finished_at: t(7012) },
    { name: "train", status: "failed", started_at: t(7012), finished_at: t(7170), error: "OOM on node m3" },
    { name: "report", status: "pending" },
  ];
  const failed = { execution_id: "r2", workflow_name: "retrain", status: "failed", error: "step train failed", started_at: t(7000), finished_at: t(7170), steps: failedSteps };
  const stale = { execution_id: "r3", workflow_name: "sweep", status: "running", _stale: true, started_at: t(100), steps: [{ name: "shard", status: "running", started_at: t(100) }] };
  const recent = [1, 2, 3, 4, 5, 6].map((n) => ({ iteration_number: n, phase: "done", status: "completed" }));
  const loop = { loop_id: "L1", status: "completed", phase: "done", current_iteration: 6, max_iterations: 6, research_goal: "tune-lr", started_at: "2026-11-24T00:00:00Z", completed_at: "2026-11-24T01:00:00Z", recent_iterations: recent };
  const session = new Log("s1").tasks([...projectWorkflow(done), ...projectWorkflow(failed), ...projectWorkflow(stale), ...projectLoop(loop)]);
  // An approval of the session's own turn and a second question on one step.
  session.turn("t1", T0 + 7190 * SEC).block("t1", { id: "b1", kind: "tool", summary: "bash rm -rf build" }, T0 + 7191 * SEC);
  session.push("ask.open", T0 + 7192 * SEC, { ask: { id: "ok", kind: "approval", prompt: "Run this command?", options: [], allowNote: false, blockId: "b1" } });
  return session.ask("q1", T0 + 7180 * SEC, "step:r2:train", "retry on m2?").ask("q2", T0 + 7185 * SEC, "step:r2:train", "keep the checkpoint?");
}

describe("goldens: rows from the projectors", () => {
  for (const width of [40, 80]) {
    test(`finished, failed and stale runs, a finished loop and three Asks at ${width} columns`, () => {
      const state = fold(projectedLog());
      const rows = renderTaskLines(state, width, { now: T0 + 7200 * SEC, focusSid: "s1" });
      expectFits(rows, width);
      expect(rows[0]).toBe(" NEEDS YOU (3)");
      expectGolden(`projected-${width}`, rows);
    });
  }
});
