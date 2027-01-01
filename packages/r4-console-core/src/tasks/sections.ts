/**
 * The Tasks list (page, drawer or dock; plan section 2.6): the trees of all
 * sessions as three ordered sections, Needs you / Running / Done.
 *
 * - **Needs you**: every open Ask, one row each, oldest first, flat. The row
 *   has the node that owns the Ask and where that comes from (its parent,
 *   else its session). An Ask no node owns (an approval of the session's own
 *   turn, a second question on the same Task, an Ask that names a Task the
 *   session does not have) is a row too: the section holds exactly what
 *   the header counts. A workflow run parked at a manual gate is a row as
 *   well (2026-12-25): it is no Ask, its verbs answer it.
 * - **Running**: each root with something live in it, and below it its nodes
 *   that have not ended. A node listed under Needs you is repeated here only
 *   when it has rows below it, so the nesting stays readable.
 * - **Done**: every subtree in which everything ended, at its own depth: a
 *   whole ended root, or an ended child of a live parent. A folded node hides
 *   its children.
 * - A step or an iteration never leaves its parent's list: a workflow's steps
 *   and a loop's iterations read as a sequence, ended ones included.
 *
 * A Task is listed once: `sessionTrees` drops the copies other sessions keep
 * of a server-owned run (2026-12-25).
 *
 * No section is capped; a client virtualises the rows.
 */

import { blockById, openAsks, sessionViews } from "../view/selectors";
import type { SessionView, ViewState } from "../view/state";
import type { Ask } from "../view/types";
import { PLAN_KIND, SEQUENCE_KINDS, type SessionTree, type TaskNode, type TreeOptions, askOwners, flattenNodes, needsUser, sessionTrees } from "./tree";
import { runAtGate } from "./verbs";

export type SectionId = "needs" | "running" | "done";

export const SECTION_TITLES: Readonly<Record<SectionId, string>> = {
  needs: "NEEDS YOU",
  running: "RUNNING",
  done: "DONE",
};

interface RowRefBase {
  /** The session the row belongs to. */
  sid: string;
  /** Indent level inside the section. */
  depth: number;
  /** Where the row comes from: `this session`, `session "mouse"`, or the
   * parent's title for a row under Needs you. Empty for a nested row. */
  origin: string;
}

/** A row under Running or Done: a node of a session's tree. */
export interface TreeRowRef extends RowRefBase {
  section: "running" | "done";
  node: TaskNode;
}

/** A row under Needs you: one open Ask. */
export interface AskRowRef extends RowRefBase {
  section: "needs";
  ask: Ask;
  /** The node that owns the Ask; absent for an Ask of the session itself. */
  node?: TaskNode;
  /** What asks: the owner's title, else the summary of the Ask's block, else
   * the kind of the Ask. */
  title: string;
}

/** A row under Needs you without an Ask: a run parked at a manual gate. Its
 * `node` has the verbs that answer it (`approve`, `reject`). */
export interface GateRowRef extends RowRefBase {
  section: "needs";
  ask?: undefined;
  node: TaskNode;
  title: string;
  /** Since when it waits; absent when no row says. */
  since?: number;
}

export type NeedsRowRef = AskRowRef | GateRowRef;

export type TaskRowRef = TreeRowRef | NeedsRowRef;

export interface TaskSections {
  needs: NeedsRowRef[];
  running: TreeRowRef[];
  done: TreeRowRef[];
  /** What a section header shows: Asks and gates waiting, roots with live work, and
   * ended subtrees (not the rows inside them). */
  counts: Record<SectionId, number>;
}

export interface SectionOptions extends TreeOptions {
  /** The session on screen: its rows come first and read `this session`. */
  focusSid?: string;
  /** Case-insensitive text; a row stays when it or a node below it matches. */
  filter?: string;
}

interface Walk {
  out: TaskSections;
  view: SessionView;
  sid: string;
  label: string;
  /** The filter, trimmed and lower-cased; empty for none. */
  needle: string;
}

function ended(node: TaskNode): boolean {
  return !node.live && !node.liveBelow;
}

function sessionLabel(view: SessionView, focusSid: string | undefined): string {
  if (view.session.id === focusSid) return "this session";
  return `session "${view.session.title || view.session.id}"`;
}

function row(walk: Walk, node: TaskNode, section: "running" | "done", depth: number, origin: string): TreeRowRef {
  return { node, section, sid: walk.sid, depth, origin };
}

/** A node and everything below it in one section; a fold hides what is below. */
function pushWhole(walk: Walk, node: TaskNode, section: "running" | "done", origin: string): void {
  walk.out[section].push(row(walk, node, section, node.depth, origin));
  if (node.folded) return;
  for (const child of node.children) pushWhole(walk, child, section, "");
}

/** A live subtree under Running, its ended children moved to Done. */
function pushRunning(walk: Walk, node: TaskNode, origin: string): void {
  if (!needsUser(node) || node.children.length > 0) walk.out.running.push(row(walk, node, "running", node.depth, origin));
  for (const child of node.children) place(walk, child, node);
}

function place(walk: Walk, node: TaskNode, parent: TaskNode | undefined): void {
  const origin = parent ? "" : walk.label;
  if (!ended(node)) return pushRunning(walk, node, origin);
  // An ended step or iteration stays in its parent's sequence.
  if (parent && SEQUENCE_KINDS.includes(node.task.kind)) return pushWhole(walk, node, "running", origin);
  walk.out.counts.done += 1;
  pushWhole(walk, node, "done", origin);
}

// ── Needs you ───────────────────────────────────────────────────────────────

/** What a session's own Ask is about: its block, else its kind. */
function sessionAskTitle(view: SessionView, ask: Ask): string {
  const block = ask.blockId === undefined ? undefined : blockById(view, ask.blockId);
  return block?.summary || block?.tool?.name || ask.kind;
}

function askRow(walk: Walk, ask: Ask, owner: TaskNode | undefined, titles: Map<string, string>): AskRowRef {
  const origin = (owner && titles.get(owner.task.id)) ?? walk.label;
  const title = owner ? owner.task.title : sessionAskTitle(walk.view, ask);
  return { section: "needs", ask, node: owner, title, sid: walk.sid, depth: 0, origin };
}

/** With a filter: an Ask of a node stays when the node does, an Ask of the
 * session when its own words match. */
function askKept(walk: Walk, ref: AskRowRef, keptIds: Set<string>): boolean {
  if (walk.needle === "") return true;
  if (ref.node) return keptIds.has(ref.node.task.id);
  return `${ref.title} ${ref.ask.prompt}`.toLowerCase().includes(walk.needle);
}

/** One row per open Ask of the session. `all` is the whole tree (who owns
 * what), `shown` the tree after the filter. */
function needsRows(walk: Walk, all: readonly TaskNode[], shown: readonly TaskNode[]): AskRowRef[] {
  const owners = askOwners(all);
  const titles = parentTitles(all);
  const keptIds = new Set(flattenNodes(shown).map((node) => node.task.id));
  return openAsks(walk.view)
    .map((ask) => askRow(walk, ask, owners.get(ask.id), titles))
    .filter((ref) => askKept(walk, ref, keptIds));
}

/** When the step a run is parked at reached its gate; else unknown. */
function gateSince(node: TaskNode): number | undefined {
  return node.children.find((child) => child.task.kind === "step" && child.task.state === "waiting")?.task.startedAt;
}

/** One row per run parked at a manual gate. */
function gateRows(walk: Walk, all: readonly TaskNode[], shown: readonly TaskNode[]): GateRowRef[] {
  const titles = parentTitles(all);
  return flattenNodes(shown)
    .filter((node) => runAtGate(node.task))
    .map((node) => ({ section: "needs", node, title: node.task.title, sid: walk.sid, depth: 0, origin: titles.get(node.task.id) ?? walk.label, since: gateSince(node) }));
}

/** Task id → the title of its parent node. */
function parentTitles(nodes: readonly TaskNode[], into = new Map<string, string>()): Map<string, string> {
  for (const node of nodes) {
    for (const child of node.children) into.set(child.task.id, node.task.title);
    parentTitles(node.children, into);
  }
  return into;
}

function addSession(out: TaskSections, { view, all, own }: SessionTree, options: SectionOptions): void {
  const needle = (options.filter ?? "").trim().toLowerCase();
  const nodes = kept(own, needle);
  const walk: Walk = { out, view, sid: view.session.id, label: sessionLabel(view, options.focusSid), needle };
  // An Ask is the session's own: its owner may be a Task listed elsewhere.
  out.needs.push(...needsRows(walk, all, kept(all, needle)), ...gateRows(walk, all, nodes));
  for (const root of nodes) {
    if (!ended(root) && root.task.kind !== PLAN_KIND) out.counts.running += 1;
    place(walk, root, undefined);
  }
}

// ── Filter ──────────────────────────────────────────────────────────────────

function matches(node: TaskNode, needle: string): boolean {
  const prompts = node.asks.map((ask) => ask.prompt).join(" ");
  const text = `${node.task.kind} ${node.task.title} ${node.task.activity ?? ""} ${prompts}`;
  return text.toLowerCase().includes(needle);
}

/** `node` with the children that match or hold a match, or null when neither
 * it nor anything below it matches. A match keeps its whole subtree. */
function prune(node: TaskNode, needle: string): TaskNode | null {
  if (matches(node, needle)) return node;
  const children = node.children.map((child) => prune(child, needle)).filter((child) => child !== null);
  return children.length > 0 ? { ...node, children, folded: false } : null;
}

function kept(nodes: TaskNode[], needle: string): TaskNode[] {
  if (needle === "") return nodes;
  return nodes.map((node) => prune(node, needle)).filter((node) => node !== null);
}

// ── Sections ────────────────────────────────────────────────────────────────

/** Since when a row under Needs you waits; a gate that does not say is last. */
export function needsSince(ref: NeedsRowRef): number | undefined {
  return ref.ask ? ref.ask.openedAt : ref.since;
}

function byAge(a: NeedsRowRef, b: NeedsRowRef): number {
  const [left, right] = [needsSince(a) ?? Number.MAX_VALUE, needsSince(b) ?? Number.MAX_VALUE];
  return left - right;
}

/** The Tasks list of every session, the focused session first. */
export function taskSections(state: ViewState, options: SectionOptions): TaskSections {
  const out: TaskSections = { needs: [], running: [], done: [], counts: { needs: 0, running: 0, done: 0 } };
  for (const tree of sessionTrees(sessionViews(state), options, options.focusSid)) addSession(out, tree, options);
  out.needs.sort(byAge);
  out.counts.needs = out.needs.length;
  return out;
}

/** The rows in display order, for a cursor: Needs you, Running, Done. */
export function sectionRows(sections: TaskSections): TaskRowRef[] {
  return [...sections.needs, ...sections.running, ...sections.done];
}
