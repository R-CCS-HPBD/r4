/**
 * One row of the task tree, for every client (plan section 2.6):
 *
 *   <glyph> <title>  <what it does now>  <n/m>  <elapsed>  [← needs you]
 *
 * `taskRowParts` gives the cells (a web client lays them out with CSS);
 * `taskRowText` lays the same cells out in `width` columns for a terminal
 * and for the shared goldens. Below 60 columns (the 40-column drawer, the
 * 44-column dock) the row is one flowing cell and the elapsed time; from 60
 * columns the title, the activity and the origin are columns.
 *
 * What never gets cut: the elapsed time, and the needs-you mark of the row
 * itself and of its ancestors. Titles and activity end in an ellipsis.
 */

import { asciiText } from "../render/ascii";
import { displayWidth, sliceColumns } from "../lib/markdown-wrap";
import { taskDisplayKind } from "../view/selectors";
import type { Task, TaskState } from "../view/types";
import { type GlyphOptions, type Tone, glyphSet, kindGlyph, toneGlyph, toneOf } from "./glyphs";
import { isPartial } from "./project";
import { type NeedsRowRef, type TaskRowRef, type TreeRowRef, needsSince } from "./sections";
import { PLAN_KIND, type TaskNode, needsUser } from "./tree";

export interface RowOptions extends GlyphOptions {
  /** Epoch milliseconds: the client's clock. */
  now: number;
  /** Minutes east of UTC for `sleeping until hh:mm`. Default 0 (UTC). */
  utcOffsetMin?: number;
}

export interface TaskRowParts {
  /** Indent levels. */
  indent: number;
  /** The leading glyph: the kind's, `?` under Needs you, or the state's for
   * a step, an iteration and an unknown kind. */
  glyph: string;
  /** `teamup paper-review`, `wf video-ai`, `job 468124`. */
  title: string;
  /** The title a narrow row uses (`paper-review`). */
  shortTitle: string;
  /** A workflow run's title without its version (`wf video-ai` of
   * `wf video-ai@1.2.0`): what a row shows when the whole title does not
   * fit, so the cut never falls inside the name (2026-12-24, audit WJ-09).
   * Absent when the title names no version. */
  plainTitle?: string;
  /** The state glyph; empty when `glyph` already is the state. */
  state: string;
  /** Progress and activity, or the Ask's prompt under Needs you. */
  what: string;
  /** `?` (`?3` for three) when Asks wait below this node. */
  badge: string;
  /** The row itself waits for the user, outside the Needs you section. */
  needsYou: boolean;
  origin: string;
  elapsed: string;
  tone: Tone;
  /** An unknown kind: a dim notice row. */
  dim: boolean;
}

// ── Text helpers ────────────────────────────────────────────────────────────

/** `12s`, `3m12s`, `14m`, `2h05m`, `3d`. */
export function elapsedLabel(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 10) return `${m}m${String(s % 60).padStart(2, "0")}s`;
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 === 0 ? `${h}h` : `${h}h${String(m % 60).padStart(2, "0")}m`;
  return `${Math.floor(h / 24)}d`;
}

/** `hh:mm` of an epoch time, `utcOffsetMin` minutes east of UTC. */
export function clockLabel(at: number, utcOffsetMin = 0): string {
  const minutes = Math.floor(at / 60_000) + utcOffsetMin;
  const ofDay = ((minutes % 1440) + 1440) % 1440;
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(Math.floor(ofDay / 60))}:${two(ofDay % 60)}`;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function joined(parts: readonly string[], separator: string): string {
  return parts.filter((part) => part !== "").join(separator);
}

/** `text` in at most `cols` columns, ending in the ellipsis when cut. */
function fit(text: string, cols: number, ellipsis: string): string {
  if (displayWidth(text) <= cols) return text;
  const room = cols - displayWidth(ellipsis);
  return room <= 0 ? sliceColumns(text, Math.max(0, cols)) : `${sliceColumns(text, room).trimEnd()}${ellipsis}`;
}

function pad(text: string, cols: number): string {
  return text + " ".repeat(Math.max(0, cols - displayWidth(text)));
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

// ── Cells ───────────────────────────────────────────────────────────────────

/** The word a kind puts before its title, and whether a narrow row keeps it. */
const KIND_WORDS: Readonly<Record<string, { word: string; narrow: boolean }>> = {
  teamup: { word: "teamup", narrow: false },
  workflow: { word: "wf", narrow: true },
  loop: { word: "loop", narrow: true },
  job: { word: "job", narrow: true },
};

function titles(task: Task): { title: string; shortTitle: string; plainTitle?: string } {
  const name = oneLine(task.title);
  const entry = Object.hasOwn(KIND_WORDS, task.kind) ? KIND_WORDS[task.kind] : undefined;
  if (!entry || name.startsWith(`${entry.word} `)) return { title: name, shortTitle: name };
  const title = `${entry.word} ${name}`;
  const at = task.kind === "workflow" ? name.lastIndexOf("@") : -1;
  return { title, shortTitle: entry.narrow ? title : name, ...(at > 0 ? { plainTitle: `${entry.word} ${name.slice(0, at)}` } : {}) };
}

/** `whole` when it fits `cols` columns, else `plain` (the same text with the
 * title without its version) when the row has one. */
function fitting(whole: string, plain: string | undefined, cols: number): string {
  return plain === undefined || displayWidth(whole) <= cols ? whole : plain;
}

function sleepingText(task: Task, activity: string, options: RowOptions): string {
  const until = task.wakeAt === undefined ? "sleeping" : `sleeping until ${clockLabel(task.wakeAt, options.utcOffsetMin)}`;
  // The state and the wake time first: a cut takes the activity, not the time.
  return joined([until, activity], ", ");
}

function failedText(activity: string): string {
  if (activity === "") return "failed";
  return activity.startsWith("failed") ? activity : `failed: ${activity}`;
}

/** What a state says in words. The glyph of queued, waiting and sleeping is
 * the same, so the word is always there. */
const STATE_TEXT: Readonly<Record<TaskState, (task: Task, activity: string, options: RowOptions) => string>> = {
  running: (_task, activity) => activity,
  done: (_task, activity) => activity,
  queued: (_task, activity) => activity || "queued",
  waiting: (_task, activity) => activity || "waiting",
  sleeping: sleepingText,
  failed: (_task, activity) => failedText(activity),
  stopped: (_task, activity) => (activity === "" ? "stopped" : `stopped: ${activity}`),
};

function progressText(task: Task): string {
  return task.progress ? `${task.progress.n}/${task.progress.m}` : "";
}

function whatText(node: TaskNode, options: RowOptions): string {
  const task = node.task;
  const words = STATE_TEXT[task.state](task, oneLine(task.activity ?? ""), options);
  const hidden = node.folded ? `(+${node.size})` : "";
  return joined([progressText(task), words, hidden], " ");
}

function elapsedOf(task: Task, now: number, live: boolean): string {
  if (task.startedAt === undefined) return "";
  const end = live ? now : task.endedAt;
  return end === undefined ? "" : elapsedLabel(end - task.startedAt);
}

function badgeOf(node: TaskNode): string {
  if (node.asksBelow === 0) return "";
  return node.asksBelow === 1 ? "?" : `?${node.asksBelow}`;
}

function knownKind(task: Task): boolean {
  return task.kind === PLAN_KIND || taskDisplayKind(task) !== null;
}

/** A row under Needs you: who asks, the question (or the gate), and its age. */
function needsParts(ref: NeedsRowRef, options: RowOptions): TaskRowParts {
  const title = oneLine(ref.title);
  const since = needsSince(ref);
  return {
    indent: ref.depth,
    glyph: toneGlyph("needs", options),
    ...(ref.node ? titles(ref.node.task) : { title, shortTitle: title }),
    state: "",
    what: oneLine(ref.ask?.prompt ?? ref.node?.task.activity ?? ""),
    badge: "",
    needsYou: false,
    origin: ref.origin,
    elapsed: since === undefined ? "" : elapsedLabel(options.now - since),
    tone: "needs",
    dim: false,
  };
}

function treeParts(ref: TreeRowRef, options: RowOptions): TaskRowParts {
  const node = ref.node;
  const tone = isPartial(node.task) ? "partial" : toneOf(node.task.state, needsUser(node));
  const state = toneGlyph(tone, options);
  const lead = kindGlyph(node.task.kind, options);
  const dim = !knownKind(node.task);
  return {
    indent: ref.depth,
    glyph: lead ?? (dim ? glyphSet(options).unknownKind : state),
    ...titles(node.task),
    state: lead === undefined && !dim ? "" : state,
    what: whatText(node, options),
    badge: badgeOf(node),
    needsYou: needsUser(node),
    origin: ref.origin,
    elapsed: elapsedOf(node.task, options.now, node.live),
    tone,
    dim,
  };
}

/** The cells of a row. */
export function taskRowParts(ref: TaskRowRef, options: RowOptions): TaskRowParts {
  return ref.section === "needs" ? needsParts(ref, options) : treeParts(ref, options);
}

// ── Layout ──────────────────────────────────────────────────────────────────

/** Below this width a row is one flowing cell (drawer and dock). */
export const NARROW_BELOW = 60;
/** From this width a row has an origin column. */
const ORIGIN_FROM = 72;
const ELAPSED_COLS = 8;
const LEAD_COLS = 3;

interface Layout {
  width: number;
  set: ReturnType<typeof glyphSet>;
}

/** The mark that must survive a cut: the ancestors' badge, the row's own. */
function mark(parts: TaskRowParts, layout: Layout, narrow: boolean): string {
  const own = narrow ? "?" : `${layout.set.needsArrow} needs you`;
  return joined([parts.badge, parts.needsYou ? own : ""], " ");
}

/** `text` cut to leave room for `tail`, then `tail`. */
function withTail(text: string, tail: string, cols: number, layout: Layout): string {
  if (tail === "") return fit(text, cols, layout.set.ellipsis);
  const head = fit(text, cols - displayWidth(tail) - 1, layout.set.ellipsis);
  return joined([head, tail], " ");
}

function narrowRow(parts: TaskRowParts, layout: Layout): string {
  const body = layout.width - LEAD_COLS;
  const time = parts.elapsed === "" ? "" : ` ${parts.elapsed}`;
  const room = body - displayWidth(time);
  const indent = clamp(2 * parts.indent, 0, Math.max(0, room - 20));
  const rest = [parts.state, parts.what];
  const plain = parts.plainTitle === undefined ? undefined : joined([parts.glyph, parts.plainTitle, ...rest], " ");
  const text = fitting(joined([parts.glyph, parts.shortTitle, ...rest], " "), plain, room - indent);
  const cell = withTail(text, mark(parts, layout, true), room - indent, layout);
  return `${" ".repeat(indent)}${pad(cell, room - indent)}${time}`;
}

function wideRow(parts: TaskRowParts, layout: Layout): string {
  const body = layout.width - LEAD_COLS;
  const leftCols = clamp(Math.floor(layout.width * 0.3), 20, 40);
  const originCols = layout.width >= ORIGIN_FROM ? clamp(Math.round(layout.width * 0.2), 16, 28) : 0;
  const spare = parts.origin === "" ? originCols : 0;
  const midCols = body - leftCols - originCols - ELAPSED_COLS + spare;
  const indent = clamp(2 * parts.indent, 0, leftCols - 12);
  const plain = parts.plainTitle === undefined ? undefined : joined([parts.glyph, parts.plainTitle], " ");
  const left = fit(fitting(joined([parts.glyph, parts.title], " "), plain, leftCols - indent - 1), leftCols - indent - 1, layout.set.ellipsis);
  const mid = withTail(joined([parts.state, parts.what], " "), mark(parts, layout, false), midCols - 1, layout);
  const origin = fit(parts.origin, originCols - spare - 1, layout.set.ellipsis);
  const cells = [" ".repeat(indent), pad(left, leftCols - indent), pad(mid, midCols), pad(origin, originCols - spare)];
  return `${cells.join("")}${parts.elapsed.padStart(ELAPSED_COLS)}`;
}

export interface RowTextOptions extends GlyphOptions {
  /** Draw the focus bar in the gutter. */
  focused?: boolean;
}

/** The cells in `width` columns: never wider, no trailing spaces. */
export function taskRowText(parts: TaskRowParts, width: number, options: RowTextOptions = {}): string {
  const layout: Layout = { width, set: glyphSet(options) };
  const lead = ` ${options.focused ? layout.set.focusBar : " "} `;
  const row = width < NARROW_BELOW ? narrowRow(parts, layout) : wideRow(parts, layout);
  const text = sliceColumns(`${lead}${row}`, Math.max(0, width)).trimEnd();
  // The joints of an activity (`round 2 · 1.2k tokens`) and its cut mark; a
  // title keeps every other character it was given (2026-12-25).
  return options.ascii ? text.replace(/ · |…/gu, asciiText) : text;
}

/** One row of the Tasks list as text. */
export function taskRow(ref: TaskRowRef, width: number, options: RowOptions & RowTextOptions): string {
  return taskRowText(taskRowParts(ref, options), width, options);
}
