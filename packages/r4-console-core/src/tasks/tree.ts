/**
 * The task tree of one session (plan section 2.6): one tree keyed by session
 * id, then parent id.
 *
 * - **Needs you** comes from open Asks only (core README, "Points for the v1
 *   freeze"): a node needs the user when an open Ask names it (`Ask.taskId`)
 *   or it points at one (`Task.askId`). A node keeps every open Ask it owns
 *   (`asks`), and the count of open Asks below a node is on every ancestor
 *   (`asksBelow`), so a client badges the whole path. An open Ask no node
 *   owns (no `taskId`, or a Task this session does not have) belongs to the
 *   session: `sections.ts` lists it, `attention.ts` counts it.
 * - **Nothing is capped and nothing is lost.** A Task whose parent is not in
 *   the session is a root. Tasks that only reach each other (a parent cycle
 *   off the wire) are rooted at the first of them.
 * - **Fold.** A subtree in which everything ended folds 60 s after its last
 *   end. A fold hides the children of a node; the nodes stay in the tree.
 *   The last 3 iterations of a loop stay open. A subtree that holds an open
 *   Ask never folds. A step or an iteration that ended without a time of its
 *   own (a loop's iteration rows carry none) ended with its parent.
 * - **Order.** Siblings that need the user come first, then running, then
 *   waiting, sleeping, ended; arrival order inside a rank. Steps and
 *   iterations are a sequence: they keep their arrival order and stand
 *   before any other child (a job nested under the run, 2026-12-25).
 * - **The session plan is the first node**: the newest `plan` block of the
 *   session's own turns, as a node of kind `plan`.
 */

import { openAsks, tasksOf, turnsOf } from "../view/selectors";
import { type SessionView, tableGet } from "../view/state";
import type { Ask, Block, BlockState, Task, TaskState } from "../view/types";
import { taskEnded } from "./project";
import { runAtGate } from "./verbs";

export const FOLD_AFTER_MS = 60_000;
export const OPEN_ITERATIONS = 3;
/** The kind of the synthetic plan node. Not a contract Task kind. */
export const PLAN_KIND = "plan";

export interface TreeOptions {
  /** Epoch milliseconds: the client's clock. */
  now: number;
  /** Default 60 s. */
  foldAfterMs?: number;
  /** How many of a loop's newest iterations never fold. Default 3. */
  openIterations?: number;
}

export interface TaskNode {
  task: Task;
  /** 0 for a root. */
  depth: number;
  /** Ordered; present even when `folded`. */
  children: TaskNode[];
  /** The node's own open Asks, oldest first. */
  asks: Ask[];
  /** The oldest of `asks`. */
  ask?: Ask;
  /** Open Asks on the nodes below this one, every one counted. */
  asksBelow: number;
  /** The node itself has not ended. */
  live: boolean;
  /** Something below it has not ended. */
  liveBelow: boolean;
  /** The newest end time in the subtree, when all of it ended and says when. */
  endedAt?: number;
  /** The children are hidden. */
  folded: boolean;
  /** Nodes below this one, at any depth. */
  size: number;
}

interface Build {
  view: SessionView;
  children: Map<string, Task[]>;
  asks: Map<string, Ask[]>;
  seen: Set<string>;
  now: number;
  foldAfterMs: number;
  openIterations: number;
}

// ── Indexes ─────────────────────────────────────────────────────────────────

/** The id of the parent when it is another Task of this session. */
function parentIn(view: SessionView, task: Task): string | undefined {
  const parent = task.parentId;
  if (parent === undefined || parent === task.id) return undefined;
  return tableGet(view.tasks, parent) ? parent : undefined;
}

function childIndex(view: SessionView, tasks: readonly Task[]): Map<string, Task[]> {
  const index = new Map<string, Task[]>();
  for (const task of tasks) {
    const parent = parentIn(view, task);
    if (parent === undefined) continue;
    const siblings = index.get(parent);
    if (siblings) siblings.push(task);
    else index.set(parent, [task]);
  }
  return index;
}

function own(index: Map<string, Ask[]>, taskId: string, ask: Ask): void {
  const asks = index.get(taskId);
  if (asks) asks.push(ask);
  else index.set(taskId, [ask]);
}

/** Task id → its open Asks, oldest first. An Ask has one owner: the Task it
 * names (`Ask.taskId`) when the session has that Task, else the first Task
 * that points at it (`Task.askId`). */
function askIndex(view: SessionView, tasks: readonly Task[]): Map<string, Ask[]> {
  const index = new Map<string, Ask[]>();
  const open = openAsks(view);
  const named = open.filter((ask) => ask.taskId !== undefined && tableGet(view.tasks, ask.taskId) !== undefined);
  for (const ask of named) own(index, ask.taskId as string, ask);
  const owned = new Set(named.map((ask) => ask.id));
  for (const task of tasks) {
    const pointed = open.find((ask) => ask.id === task.askId && !owned.has(ask.id));
    if (!pointed) continue;
    own(index, task.id, pointed);
    owned.add(pointed.id);
  }
  for (const asks of index.values()) asks.sort((a, b) => a.openedAt - b.openedAt);
  return index;
}

// ── Nodes ───────────────────────────────────────────────────────────────────

/** The kinds that are a sequence under their parent: they keep their
 * arrival order and never leave their parent's list. */
export const SEQUENCE_KINDS: readonly string[] = ["step", "iteration"];

const STATE_RANK: Readonly<Record<TaskState, number>> = {
  running: 1,
  queued: 2,
  waiting: 2,
  sleeping: 3,
  done: 4,
  failed: 4,
  stopped: 4,
};

/** The node itself waits for the user: an open Ask, or a run parked at a
 * manual gate (2026-12-25). */
export function needsUser(node: Pick<TaskNode, "task" | "ask">): boolean {
  return node.ask !== undefined || runAtGate(node.task);
}

function rank(node: TaskNode): number {
  if (needsUser(node) || node.asksBelow > 0) return 0;
  if (node.liveBelow && !node.live) return 1;
  return STATE_RANK[node.task.state];
}

/** The sequence as it arrived, then the other siblings by rank, arrival
 * order inside a rank. */
function ordered(nodes: TaskNode[]): TaskNode[] {
  const sequence = nodes.filter((node) => SEQUENCE_KINDS.includes(node.task.kind));
  const others = nodes.filter((node) => !SEQUENCE_KINDS.includes(node.task.kind));
  return [...sequence, ...byRank(others)];
}

function byRank(nodes: TaskNode[]): TaskNode[] {
  return nodes
    .map((node, index) => ({ node, index, rank: rank(node) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((entry) => entry.node);
}

function sum(nodes: readonly TaskNode[], value: (node: TaskNode) => number): number {
  return nodes.reduce((total, node) => total + value(node), 0);
}

/** When a Task ended. A step or an iteration that ended without a time of
 * its own ended, at the latest, when its parent did: without this a finished
 * run or loop whose rows carry no end per row would never fold. */
function ownEnd(task: Task, parentEnd: number | undefined): number | undefined {
  if (task.endedAt !== undefined || !taskEnded(task.state)) return task.endedAt;
  return SEQUENCE_KINDS.includes(task.kind) ? parentEnd : undefined;
}

/** The newest end in a subtree that ended, or undefined when a part of it
 * is live or gives no end time. `end` is the end of the subtree's own Task. */
function subtreeEnd(end: number | undefined, children: readonly TaskNode[]): number | undefined {
  const ends = [end, ...children.map((child) => child.endedAt)];
  const known = ends.filter((one) => one !== undefined);
  return known.length === ends.length ? Math.max(...known) : undefined;
}

function node(build: Build, task: Task, depth: number, parentEnd?: number): TaskNode {
  build.seen.add(task.id);
  const end = ownEnd(task, parentEnd);
  const below = (build.children.get(task.id) ?? []).filter((child) => !build.seen.has(child.id));
  const children = ordered(below.map((child) => node(build, child, depth + 1, end)));
  const live = !taskEnded(task.state);
  const liveBelow = children.some((child) => child.live || child.liveBelow);
  const asks = build.asks.get(task.id) ?? [];
  return {
    task,
    depth,
    children,
    asks,
    ask: asks[0],
    asksBelow: sum(children, (child) => child.asksBelow + child.asks.length),
    live,
    liveBelow,
    endedAt: live || liveBelow ? undefined : subtreeEnd(end, children),
    folded: false,
    size: sum(children, (child) => child.size + 1),
  };
}

// ── Fold ────────────────────────────────────────────────────────────────────

/** The ids of the newest `keep` iterations among `children`. */
function openIterationIds(children: readonly TaskNode[], keep: number): Set<string> {
  const iterations = children.filter((child) => child.task.kind === "iteration");
  return new Set(iterations.slice(Math.max(0, iterations.length - keep)).map((child) => child.task.id));
}

function folds(build: Build, item: TaskNode, keptOpen: boolean): boolean {
  if (keptOpen || item.children.length === 0 || item.endedAt === undefined) return false;
  if (item.ask || item.asksBelow > 0) return false;
  return build.now - item.endedAt >= build.foldAfterMs;
}

function fold(build: Build, item: TaskNode, keptOpen: boolean): void {
  item.folded = folds(build, item, keptOpen);
  const open = openIterationIds(item.children, build.openIterations);
  for (const child of item.children) fold(build, child, open.has(child.task.id));
}

// ── The plan node ───────────────────────────────────────────────────────────

const PLAN_STATE: Readonly<Record<BlockState, TaskState>> = {
  running: "running",
  waiting: "waiting",
  ok: "done",
  failed: "failed",
  blocked: "stopped",
  stopped: "stopped",
};

function newestPlanBlock(view: SessionView): Block | undefined {
  for (const turn of turnsOf(view).reverse()) {
    const block = turn.blocks.findLast((candidate) => candidate.kind === PLAN_KIND);
    if (block) return block;
  }
  return undefined;
}

/** The id of a session's plan node. */
export function planTaskId(sid: string): string {
  return `plan:${sid}`;
}

function planNode(view: SessionView): TaskNode | undefined {
  const block = newestPlanBlock(view);
  if (!block) return undefined;
  const state = PLAN_STATE[block.state];
  const task: Task = {
    id: planTaskId(view.session.id),
    sessionId: view.session.id,
    kind: PLAN_KIND,
    title: "plan",
    activity: block.summary === "" ? undefined : block.summary,
    state,
    steerable: false,
    startedAt: block.startedAt,
    endedAt: block.endedAt,
  };
  const asks = openAsks(view).filter((open) => open.blockId === block.id && open.taskId === undefined);
  const live = !taskEnded(state);
  return { task, depth: 0, children: [], asks, ask: asks[0], asksBelow: 0, live, liveBelow: false, endedAt: block.endedAt, folded: false, size: 0 };
}

// ── The tree ────────────────────────────────────────────────────────────────

function roots(build: Build, tasks: readonly Task[]): TaskNode[] {
  const top = tasks.filter((task) => parentIn(build.view, task) === undefined).map((task) => node(build, task, 0));
  // What is left reaches only itself: a parent cycle. Root each at its first Task.
  for (const task of tasks) {
    if (!build.seen.has(task.id)) top.push(node(build, task, 0));
  }
  return ordered(top);
}

/** The Tasks of a session as a tree: the plan node first, then the roots in
 * order, each with its ordered children. */
export function taskTree(view: SessionView, options: TreeOptions): TaskNode[] {
  const tasks = tasksOf(view);
  const build: Build = {
    view,
    children: childIndex(view, tasks),
    asks: askIndex(view, tasks),
    seen: new Set(),
    now: options.now,
    foldAfterMs: options.foldAfterMs ?? FOLD_AFTER_MS,
    openIterations: options.openIterations ?? OPEN_ITERATIONS,
  };
  const top = roots(build, tasks);
  for (const root of top) fold(build, root, false);
  return planFirst(view, top, planNode(view));
}

/**
 * The plan node first. The plan of record (2026-12-24, audit TODO-2, D3) is
 * a real Task with the plan node's id and its steps below it: it takes the
 * place of the node made from the Thread's plan block, and keeps that
 * block's open Asks, so a session never shows two plan rows.
 */
function planFirst(view: SessionView, top: TaskNode[], gate: TaskNode | undefined): TaskNode[] {
  const id = planTaskId(view.session.id);
  const record = top.find((root) => root.task.id === id);
  if (!record) return gate ? [gate, ...top] : top;
  const rest = top.filter((root) => root !== record);
  if (!gate || gate.asks.length === 0) return [record, ...rest];
  const asks = [...record.asks, ...gate.asks];
  return [{ ...record, asks, ask: asks[0] }, ...rest];
}

/** `nodes` without the Tasks in `seen`, at any depth; the same objects where
 * nothing goes. */
function unseen(nodes: readonly TaskNode[], seen: ReadonlySet<string>): TaskNode[] {
  return nodes.filter((item) => !seen.has(item.task.id)).map((item) => {
    const children = unseen(item.children, seen);
    if (children.length === item.children.length && children.every((child, index) => child === item.children[index])) return item;
    return { ...item, children, size: sum(children, (child) => child.size + 1), liveBelow: children.some((child) => child.live || child.liveBelow) };
  });
}

/** One session's tree in a list of several. */
export interface SessionTree {
  view: SessionView;
  /** The whole tree of the session. */
  all: TaskNode[];
  /** `all` without the Tasks an earlier session of the list has. */
  own: TaskNode[];
}

/**
 * The trees of several sessions, each Task once (2026-12-25). Team-ups,
 * loops, runs and jobs are the server's: every session that was on screen
 * keeps its last copy, so after a switch the same run was listed and
 * counted twice. The session `focusSid` comes first and its copy wins (it
 * is the one the poll feeds); then the order of `views`.
 */
export function sessionTrees(views: readonly SessionView[], options: TreeOptions, focusSid?: string): SessionTree[] {
  const seen = new Set<string>();
  const focus = views.filter((view) => view.session.id === focusSid);
  return [...focus, ...views.filter((view) => view.session.id !== focusSid)].map((view) => {
    const all = taskTree(view, options);
    const own = unseen(all, seen);
    for (const item of flattenNodes(own)) seen.add(item.task.id);
    return { view, all, own };
  });
}

/** Every node of `nodes` and below, parents first. Folded children included. */
export function flattenNodes(nodes: readonly TaskNode[]): TaskNode[] {
  return nodes.flatMap((item) => [item, ...flattenNodes(item.children)]);
}

/** Ask id → the node that owns it. An open Ask that is not a key belongs to
 * the session itself. */
export function askOwners(nodes: readonly TaskNode[]): Map<string, TaskNode> {
  const owners = new Map<string, TaskNode>();
  for (const item of flattenNodes(nodes)) {
    for (const ask of item.asks) owners.set(ask.id, item);
  }
  return owners;
}

/** The nodes from a root down to the Task `taskId`, or [] when it is not in
 * `nodes`: the path a client opens to show that Task. */
export function nodePath(nodes: readonly TaskNode[], taskId: string): TaskNode[] {
  for (const item of nodes) {
    if (item.task.id === taskId) return [item];
    const below = nodePath(item.children, taskId);
    if (below.length > 0) return [item, ...below];
  }
  return [];
}
