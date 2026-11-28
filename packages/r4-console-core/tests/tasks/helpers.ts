/** Shared builders for the task-tree tests: op logs with explicit times, the
 * background-work scenario of plan section 2.3 [80-D], and the golden files. */

import { expect } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { type TaskNode, type TaskUpsert, taskTree } from "../../src/tasks";
import { type SessionView, type ViewState, applyOps, emptyViewState, sessionView } from "../../src/view";
import { type RawOp, session } from "../view/helpers";

/** 2026-11-24T00:00:00Z, the frozen clock of the fixture recordings. */
export const T0 = Date.UTC(2026, 10, 24, 0, 0, 0);
export const SEC = 1000;
export const MIN = 60 * SEC;

/** An op log of one session: seq counts up, `at` is given per op. */
export class Log {
  readonly ops: RawOp[] = [];

  constructor(
    readonly sid: string,
    title = "fit residuals",
    at = T0,
  ) {
    const row = session({ id: sid, title });
    this.push("session.snapshot", at, { session: row, turns: [], tasks: [], asks: [], artifacts: [] });
  }

  push(op: string, at: number, fields: Record<string, unknown>): this {
    this.ops.push({ v: 1, sid: this.sid, seq: this.ops.length + 1, at, op, ...fields });
    return this;
  }

  task(task: TaskUpsert | Record<string, unknown>, at = T0): this {
    return this.push("task.upsert", at, { task });
  }

  tasks(tasks: readonly TaskUpsert[], at = T0): this {
    for (const task of tasks) this.task(task, at);
    return this;
  }

  /** An open approval on `taskId` (or on the session without one). */
  ask(id: string, at: number, taskId?: string, prompt = "run this?"): this {
    const options = [{ id: "y", label: "Yes, once" }, { id: "n", label: "No" }];
    return this.push("ask.open", at, { ask: { id, kind: "approval", prompt, options, allowNote: true, taskId } });
  }

  resolve(id: string, at: number): this {
    return this.push("ask.resolve", at, { askId: id, answer: "y" });
  }

  turn(id: string, at: number, user = "hello"): this {
    return this.push("turn.open", at, { turn: { id, user } });
  }

  closeTurn(id: string, at: number): this {
    return this.push("turn.close", at, { turnId: id, status: "done" });
  }

  block(turnId: string, block: Record<string, unknown>, at: number): this {
    return this.push("block.add", at, { block: { turnId, ...block } });
  }
}

export function fold(...logs: Log[]): ViewState {
  return logs.reduce((state, log) => applyOps(state, log.ops), emptyViewState());
}

export function viewOf(state: ViewState, sid: string): SessionView {
  const view = sessionView(state, sid);
  if (!view) throw new Error(`no session ${sid}`);
  return view;
}

export function treeOf(log: Log, now: number): TaskNode[] {
  return taskTree(viewOf(fold(log), log.sid), { now });
}

/** A tree as nested `id` lines, two spaces per level; `[folded]` marked. */
export function outline(nodes: readonly TaskNode[]): string[] {
  return nodes.flatMap((node) => [
    `${"  ".repeat(node.depth)}${node.task.id}${node.folded ? " [folded]" : ""}`,
    ...outline(node.children),
  ]);
}

// ── The scenario of plan section 2.3 [80-D] ─────────────────────────────────

/** The clock of the scenario: the team-up started 3m12s ago. */
export const NOW = T0 + 30 * MIN;
/** 02:00 UTC on the same day. */
export const WAKE = T0 + 2 * 60 * MIN;

const TEAM = "teamup:paper-review";

/** Session `s1`: a plan, a team-up with four roles (one done, one running
 * with a job, one asking, one waiting) and a sleeping loop. */
export function paperReview(): Log {
  const start = NOW - 192 * SEC;
  return new Log("s1")
    .turn("t0", T0)
    .block("t0", { id: "b-plan", kind: "plan", state: "ok", summary: "3/5 to-dos" }, T0)
    .closeTurn("t0", T0 + SEC)
    .turn("t1", start, '/teamup run paper-review "check the fit section"')
    .block("t1", { id: "b-team", kind: "task", summary: "teamup paper-review", ref: { taskId: TEAM } }, start)
    .task({ id: TEAM, kind: "teamup", title: "paper-review", state: "running", progress: { n: 1, m: 4 }, startedAt: start }, start)
    .task(role("literature", { state: "done", activity: "9 tools", startedAt: start, endedAt: start + 100 * SEC }), start)
    .task(role("experiment", { state: "running", activity: "sbatch fit_array.sh · 6 tools", startedAt: NOW - 178 * SEC }), start)
    .task(job("468124", "role:experiment", { activity: "rccs ng-dgx-m3 · array 3/8", startedAt: NOW - 130 * SEC }), start)
    .task(role("reviewer", { state: "waiting", askId: "a1", startedAt: NOW - 60 * SEC }), start)
    .task(role("writer", { state: "waiting" }), start)
    .task({ id: "loop:tune-lr", kind: "loop", title: "tune-lr", state: "sleeping", activity: "iteration 4", wakeAt: WAKE, startedAt: NOW - 120 * MIN }, start)
    .ask("a1", NOW - 21 * SEC, "role:reviewer", "write results/fit.md?");
}

/** Session `s2` ("mouse"): one workflow run at step 3 of 7. */
export function mouse(): Log {
  const run = { id: "workflow:video-ai", kind: "workflow", title: "video-ai", state: "running", progress: { n: 3, m: 7 }, activity: "detect (rccs)", startedAt: NOW - 6 * MIN };
  return new Log("s2", "mouse").task(run, NOW - 6 * MIN);
}

export function role(name: string, fields: Record<string, unknown>): Record<string, unknown> {
  return { id: `role:${name}`, parentId: TEAM, kind: "role", title: name, ...fields };
}

export function job(id: string, parentId: string | undefined, fields: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: `job:${id}`, parentId, kind: "job", title: id, state: "running", external: { jobId: id }, ...fields };
}

// ── Goldens ─────────────────────────────────────────────────────────────────

const GOLDEN_DIR = resolve(import.meta.dir, "..", "golden", "tasks");

/** Compare `lines` with `tests/golden/tasks/<name>.txt`. With
 * `UPDATE_GOLDEN=1` the file is written instead (review the diff). */
export function expectGolden(name: string, lines: readonly string[]): void {
  const path = join(GOLDEN_DIR, `${name}.txt`);
  const text = `${lines.join("\n")}\n`;
  if (process.env.UPDATE_GOLDEN === "1") writeFileSync(path, text);
  expect(existsSync(path)).toBe(true);
  expect(text).toBe(readFileSync(path, "utf8"));
}
