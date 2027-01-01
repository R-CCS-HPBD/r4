/**
 * The attention summary (`N running · M need you`, plan principle 5) and the
 * Ask lookup of Ctrl+G (plan section 2.6).
 *
 * - **running** counts top-level work: every root Task with something live
 *   in it, plus the session's own running turn unless that turn already
 *   shows one of those Tasks as a task block (the turn and the work it
 *   started are one thing to the user). The plan node is not work.
 * - **needs you** counts open Asks, with or without a Task, and the
 *   workflow runs parked at a manual gate (2026-12-25).
 *
 * Counts are per session, so two busy sessions keep separate numbers; the
 * header of a client shows the sum, a Task that several sessions keep a copy
 * of counted once (`sessionTrees`, 2026-12-25).
 */

import { openAsks, runningTurn, sessionViews } from "../view/selectors";
import type { SessionView, ViewState } from "../view/state";
import type { Ask } from "../view/types";
import { PLAN_KIND, type SessionTree, type TaskNode, type TreeOptions, askOwners, flattenNodes, nodePath, sessionTrees, taskTree } from "./tree";
import { runAtGate } from "./verbs";

export interface Attention {
  running: number;
  needsYou: number;
}

const CLOCK_FREE: TreeOptions = { now: 0 };

function isWork(node: TaskNode): boolean {
  return node.task.kind !== PLAN_KIND && (node.live || node.liveBelow);
}

/** The session's own running turn counts unless one of its task blocks
 * points at a live Task. */
function turnCounts(view: SessionView, nodes: readonly TaskNode[]): boolean {
  const turn = runningTurn(view);
  if (!turn) return false;
  const live = new Set(flattenNodes(nodes).filter((node) => node.live).map((node) => node.task.id));
  return !turn.blocks.some((block) => block.ref?.taskId !== undefined && live.has(block.ref.taskId));
}

function treeAttention({ view, all, own }: SessionTree): Attention {
  const running = own.filter(isWork).length + (turnCounts(view, all) ? 1 : 0);
  const gates = flattenNodes(own).filter((node) => runAtGate(node.task)).length;
  return { running, needsYou: openAsks(view).length + gates };
}

export function sessionAttention(view: SessionView): Attention {
  const all = taskTree(view, CLOCK_FREE);
  return treeAttention({ view, all, own: all });
}

/** The sum over every session: what the header row shows. `focusSid` is the
 * session on screen: its copy of a Task is the one counted. */
export function attention(state: ViewState, focusSid?: string): Attention {
  const total: Attention = { running: 0, needsYou: 0 };
  for (const tree of sessionTrees(sessionViews(state), CLOCK_FREE, focusSid)) {
    const one = treeAttention(tree);
    total.running += one.running;
    total.needsYou += one.needsYou;
  }
  return total;
}

/** `2 running · 1 needs you`; `quiet` (default `idle`) when both are zero. */
export function attentionLabel(counts: Attention, quiet = "idle"): string {
  const parts: string[] = [];
  if (counts.running > 0) parts.push(`${counts.running} running`);
  if (counts.needsYou > 0) parts.push(`${counts.needsYou} ${counts.needsYou === 1 ? "needs" : "need"} you`);
  return parts.length > 0 ? parts.join(" · ") : quiet;
}

/** The header summary of a client that shows `focusSid`: the counts of all
 * sessions, or that session's `error` or `idle` when nothing runs or waits. */
export function headerAttention(state: ViewState, focusSid: string): string {
  const focus = sessionViews(state).find((view) => view.session.id === focusSid);
  return attentionLabel(attention(state, focusSid), focus?.session.state === "error" ? "error" : "idle");
}

/** Where an open Ask is: its session, and the Tasks from a root down to the
 * one that asks. */
export interface AskTarget {
  ask: Ask;
  sid: string;
  /** Root first; the last id is the asking Task. Every id is a Task of the
   * session (`view.tasks`). Empty for an Ask no Task owns: an approval of
   * the session's own turn, a plan gate (the plan node is not a Task) or an
   * Ask that names a Task the session does not have. `ask.blockId` then
   * names the block to show, when the Ask has one. */
  path: string[];
}

function target(view: SessionView, nodes: readonly TaskNode[], owner: TaskNode | undefined, ask: Ask): AskTarget {
  const inTree = owner !== undefined && owner.task.kind !== PLAN_KIND;
  const path = inTree ? nodePath(nodes, owner.task.id).map((node) => node.task.id) : [];
  return { ask, sid: view.session.id, path };
}

/** The runs parked at a manual gate, each once, the focused session first:
 * what still waits for the user when no Ask is open (Ctrl+G). */
export function gatedRuns(state: ViewState, focusSid?: string): { sid: string; taskId: string }[] {
  return sessionTrees(sessionViews(state), CLOCK_FREE, focusSid).flatMap(({ view, own }) =>
    flattenNodes(own)
      .filter((node) => runAtGate(node.task))
      .map((node) => ({ sid: view.session.id, taskId: node.task.id })),
  );
}

/** Every open Ask in every session, oldest first; ties keep session order. */
export function askQueue(state: ViewState): AskTarget[] {
  const all = sessionViews(state).flatMap((view) => {
    const nodes = taskTree(view, CLOCK_FREE);
    const owners = askOwners(nodes);
    return openAsks(view).map((ask) => target(view, nodes, owners.get(ask.id), ask));
  });
  return all.sort((a, b) => a.ask.openedAt - b.ask.openedAt);
}

/** Ctrl+G: the oldest open Ask in any session. */
export function oldestAsk(state: ViewState): AskTarget | undefined {
  return askQueue(state)[0];
}

/** Ctrl+G again: the open Ask after `askId` in age order, wrapping to the
 * oldest; the oldest when `askId` is not open any more. */
export function nextAsk(state: ViewState, askId: string | undefined): AskTarget | undefined {
  const queue = askQueue(state);
  const at = queue.findIndex((entry) => entry.ask.id === askId);
  return queue[(at + 1) % Math.max(1, queue.length)];
}
