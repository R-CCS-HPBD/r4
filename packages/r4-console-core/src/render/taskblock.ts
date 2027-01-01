/**
 * The task and run blocks of the Thread (plan sections 2.5 and 2.6): the one
 * live row a Task has in the turn that started it, and the children of a
 * run, one row each.
 *
 * The Tasks page, its tree and its row are lane UX-T1 (src/tasks). This file
 * draws only what the Thread shows, from the same Task rows.
 */

import { displayWidth } from "../lib/markdown-wrap";
import { taskChildren, turnsOf } from "../view/selectors";
import { tableGet } from "../view/state";
import { isPartial } from "../tasks/project";
import type { Block, Task } from "../view/types";
import { type RenderCtx, expandLevel, glyph, narrowed, shift } from "./context";
import { formatClock, formatElapsed, formatLiveElapsed } from "./format";
import { MARK, SEP, type StateKey, taskStateKey } from "./glyphs";
import { safeData } from "./safe";
import { type Line, type Span, jointed, justify, line, pad, span, spansWidth, truncateSpans } from "./spans";

/** Blocks of a child shown in place when its row is expanded. */
export const PEEK_BLOCKS = 5;

/** The state mark of a Task; one that did a part of its work has the
 * warning mark, not the tick (2026-12-25). */
function markOf(task: Task): StateKey {
  return isPartial(task) ? "blocked" : taskStateKey(task.state);
}

type RenderBlock = (block: Block, ctx: RenderCtx) => Line[];

/** Kinds drawn as a run (`▶`), with the word that names them. */
const RUN_WORD: Record<string, string> = { teamup: "teamup", workflow: "wf", loop: "loop", job: "job" };

const STATE_WORD: Record<string, string> = {
  queued: "queued",
  running: "running",
  waiting: "waiting for you",
  sleeping: "sleeping",
  done: "done",
  failed: "failed",
  stopped: "stopped",
};

const LIVE_STATES = new Set(["queued", "running", "waiting", "sleeping"]);

export function isRunTask(task: Pick<Task, "kind">): boolean {
  return Object.hasOwn(RUN_WORD, task.kind);
}

/** `teamup paper-review`, `wf video-ai`; a plain title for an agent. */
export function taskLabel(task: Pick<Task, "kind" | "title">): string {
  return isRunTask(task) ? `${RUN_WORD[task.kind]} ${task.title}` : task.title;
}

export function isLiveTask(task: Pick<Task, "state">): boolean {
  return LIVE_STATES.has(task.state);
}

export function taskElapsed(task: Task, ctx: RenderCtx): string {
  if (task.startedAt === undefined) return "";
  if (task.endedAt !== undefined) return formatElapsed(task.endedAt - task.startedAt);
  return formatLiveElapsed(ctx.now - task.startedAt);
}

/** What the Task does now; a state word when it says nothing. */
function activityOf(task: Task, ctx: RenderCtx): string {
  if (task.activity) return task.activity;
  if (task.state === "sleeping" && task.wakeAt !== undefined) {
    return `sleeping until ${formatClock(task.wakeAt, ctx.ui.tzOffsetMin)}`;
  }
  return STATE_WORD[task.state] ?? task.state;
}

const NEEDS_YOU = `${MARK.needsYou} needs you`;

function joined(parts: string[], separator: string): string {
  return parts.filter((part) => part !== "").join(separator);
}

// ── agent, role, step, iteration ────────────────────────────────────────────

function agentLive(task: Task, block: Block, ctx: RenderCtx): Line {
  const key = taskStateKey(task.state);
  const head = [span(`${MARK.child} `), span(task.title), ...jointed(task.activity ? `: ${task.activity}` : "")];
  const clock = joined([taskElapsed(task, ctx), block.summary], SEP);
  const tail = [span("  "), glyph(ctx, key), span(clock ? ` ${clock}` : "", "dim")];
  if (task.state === "waiting") tail.push(span(`  ${NEEDS_YOU}`, "needsYou"));
  // The state and the clock stay; a tail longer than half the row is cut too.
  const room = Math.max(ctx.avail - spansWidth(tail), Math.floor(ctx.avail / 2));
  return { spans: truncateSpans([...truncateSpans(line(...head).spans, room), ...line(...tail).spans], ctx.avail) };
}

/** What the finished sub-agent said: the block's summary, but the Task's
 * activity (the first line of its result) when the summary only repeats the
 * title (2026-12-25: `⤷ check the units ✓ 41s · check the units`). */
function agentResult(task: Task, block: Block): string {
  const activity = task.activity ?? "";
  const said = block.summary === task.title ? "" : block.summary;
  return said || activity;
}

/** `⤷ reviewer ✓ 41s · 7 tools — "residuals look gaussian"`. */
function agentDone(task: Task, block: Block, ctx: RenderCtx): Line {
  const key = taskStateKey(task.state);
  const tail = joined([taskElapsed(task, ctx), agentResult(task, block)], SEP);
  const spans = [span(`${MARK.child} `), span(`${task.title} `), glyph(ctx, key), span(tail ? ` ${tail}` : "", "dim")];
  return { spans: truncateSpans(line(...spans).spans, ctx.avail) };
}

/** The last blocks of the child's own turns, in the same grammar. */
function peekLines(task: Task, ctx: RenderCtx, renderBlock: RenderBlock): Line[] {
  const blocks = turnsOf(ctx.view, task.id).flatMap((turn) => turn.blocks);
  const quiet = { ...narrowed(ctx, 2), ui: { ...ctx.ui, expand: {}, detail: false } };
  return shift(blocks.slice(-PEEK_BLOCKS).flatMap((block) => renderBlock(block, quiet)), 2);
}

function agentLines(task: Task, block: Block, ctx: RenderCtx, renderBlock: RenderBlock): Line[] {
  const head = isLiveTask(task) ? agentLive(task, block, ctx) : agentDone(task, block, ctx);
  const open = expandLevel(ctx, block.id) > 0;
  return open ? [head, ...peekLines(task, ctx, renderBlock)] : [head];
}

// ── run: team-up, loop, workflow, job ───────────────────────────────────────

function progressOf(task: Task): string {
  return task.progress ? `${task.progress.n}/${task.progress.m}` : "";
}

/** `⠋ 3/7 detect (cluster-a) · 6m`. */
function runStatus(task: Task, ctx: RenderCtx): Span[] {
  const what = joined([progressOf(task), task.activity ?? ""], " ");
  const text = joined([what, taskElapsed(task, ctx)], SEP);
  return line(glyph(ctx, markOf(task)), span(text ? ` ${text}` : "", "dim")).spans;
}

function runHead(task: Task, ctx: RenderCtx): Line {
  const label = [span(`${MARK.run} `), span(taskLabel(task))];
  const status = runStatus(task, ctx);
  if (isLiveTask(task)) return { spans: justify(label, status, ctx.avail) };
  return { spans: truncateSpans([...label, span(" "), ...status], ctx.avail) };
}

/** `⤷ reviewer     ? wants to write results/fit.md    ← needs you   21s`. */
function childLine(task: Task, ctx: RenderCtx, titleWidth: number): Line {
  const title = task.title + " ".repeat(Math.max(0, titleWidth - displayWidth(task.title)));
  const left = [span(`${MARK.child} `), span(`${title}  `), glyph(ctx, markOf(task)), ...jointed(` ${activityOf(task, ctx)}`)];
  const elapsed = taskElapsed(task, ctx);
  const needs = task.state === "waiting" ? [span(NEEDS_YOU, "needsYou"), pad(elapsed ? 3 : 0)] : [];
  const right = line(...needs, span(elapsed, "dim")).spans;
  return { spans: justify(left, right, ctx.avail) };
}

function childLines(task: Task, ctx: RenderCtx): Line[] {
  const children = taskChildren(ctx.view, task.id);
  const titleWidth = Math.min(24, Math.max(0, ...children.map((child) => displayWidth(child.title))));
  const inner = narrowed(ctx, 2);
  return shift(children.map((child) => childLine(child, inner, titleWidth)), 2);
}

/** A running run shows its children; a finished one folds to its head. */
function runLines(task: Task, block: Block, ctx: RenderCtx): Line[] {
  const open = isLiveTask(task) || expandLevel(ctx, block.id) > 0;
  return open ? [runHead(task, ctx), ...childLines(task, ctx)] : [runHead(task, ctx)];
}

/** The lines of a task block. A block whose Task has not arrived yet is a
 * dim row, so the thread never shows a hole. */
export function taskLines(source: Block, ctx: RenderCtx, renderBlock: RenderBlock): Line[] {
  const block = safeData(source);
  const id = block.ref?.taskId;
  const task = id === undefined ? undefined : tableGet(ctx.view.tasks, id);
  if (!task) return [{ spans: truncateSpans([span(`${MARK.child} ${block.summary || "task"}`, "dim")], ctx.avail) }];
  return isRunTask(task) ? runLines(task, block, ctx) : agentLines(task, block, ctx, renderBlock);
}
