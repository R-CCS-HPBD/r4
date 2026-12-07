/**
 * The Tasks side region of shell2 as one state (lane UX-S4, the mount):
 * where it is, what the list shows, which keys it has, the verb menu and
 * the child Thread on screen. Pure: the app keeps a `SideState` in a signal,
 * draws `sideFrame` and runs the `SideAction` that `sideKey` returns.
 *
 * The list is drawn while it is open (Ctrl+T) and has the keys while it is
 * `focused` or its verb menu is open; the composer has them otherwise.
 * Lane L4 2026-12-04 (plan P2): visible and "has the keys" are two things,
 * so Tab hands the keys to the composer and the drawer stays on screen. A
 * dock that the width and the setting show (160 columns and wider,
 * `tasks: auto`) is drawn without the keys and without a focus bar.
 */

import type { Row } from "../../../../r4-console-core/src/render/index";
import { type TaskRowRef, type TaskSections, sectionRows, taskSections, taskVerbs } from "../../../../r4-console-core/src/tasks/index";
import { type Task, type ViewState, sessionView } from "../../../../r4-console-core/src/view/index";
import { tableGet } from "../../../../r4-console-core/src/view/state";
import { idTail, verbCommand } from "../menu/actions";
import { menuKey, openMenu } from "../menu/model";
import type { MenuState, VerbCommand } from "../menu/types";
import { applyFolds } from "./folds";
import { cursorIndex, initialList, listKey } from "./list-state";
import { panelRows } from "./panel";
import { sidePlacement } from "./placement";
import { enterTask, gotoAsk, leaveTask, sessionPath } from "./thread-nav";
import type { ListEffect, Placement, SideMode, TasksListState, TasksSetting, ThreadPath } from "./types";
import { PAGE_BELOW } from "./types";
import { listLineCount, rowLine, windowStart } from "./window";

export interface SideState {
  /** Ctrl+T: the list is on screen. */
  open: boolean;
  /** The open list has the keys (Ctrl+T, `/tasks`, Tab back from the
   * composer); false: it is drawn and the composer has the keys. */
  focused: boolean;
  setting: TasksSetting;
  list: TasksListState;
  /** The first list line shown, as last drawn. */
  start: number;
  menu: MenuState | null;
  /** The Task the open menu is for. */
  menuTask: { sid: string; taskId: string } | null;
  /** The child Thread on screen. */
  path: ThreadPath;
  /** The Ask whose card is open (`ThreadUi.answering`). */
  answering?: string;
}

export function initialSide(setting: TasksSetting = "auto"): SideState {
  return { open: false, focused: false, setting, list: initialList(), start: 0, menu: null, menuTask: null, path: sessionPath() };
}

/** The list or its menu has the keys. */
export function sideHasKeys(side: SideState): boolean {
  return (side.open && side.focused) || side.menu !== null;
}

/** The list is drawn at `width`. Under `PAGE_BELOW` an open list is a page
 * over the composer, so only a list with the keys is drawn there: one that
 * lost them (a resize) waits until the terminal is wide again. */
export function sideShown(side: SideState, width: number): boolean {
  return side.open && (side.focused || width >= PAGE_BELOW);
}

/** The list keeps being drawn and the composer gets the keys (Tab, `/`, a
 * click on the Thread). A page cannot stay under the composer: under
 * `PAGE_BELOW` the list closes instead. */
export function blurSide(side: SideState, width: number): SideState {
  if (!sideHasKeys(side)) return side;
  const closed = { ...side, menu: null, menuTask: null };
  return width < PAGE_BELOW ? { ...closed, open: false, focused: false } : { ...closed, focused: false };
}

/** The open list takes the keys back (Tab on an empty composer, a click). */
export function focusSide(side: SideState): SideState {
  return side.open && !side.focused ? { ...side, focused: true } : side;
}

export interface SideInput {
  state: ViewState;
  /** The session on screen. */
  sid: string;
  /** The whole terminal. */
  width: number;
  /** Rows of the region (between header and footer, or the page's list). */
  height: number;
  now: number;
  spinnerFrame?: number;
  ascii?: boolean;
  /** The static running mark in place of the spinner (lane UX-S7). */
  reducedMotion?: boolean;
  /** Minutes east of UTC for `sleeping until hh:mm`; absent: UTC. */
  utcOffsetMin?: number;
}

/** Rows of the region in a terminal `height` rows tall: a page leaves the
 * header, the filter row and the footer; a drawer and a dock run from below
 * the header to above the footer. `menuRows` (an open verb menu in the
 * dock) come off a page. */
export function sideHeight(mode: SideMode, height: number, menuRows = 0): number {
  return Math.max(1, mode === "page" ? height - 3 - menuRows : height - 2);
}

export interface SideFrame {
  placement: Placement;
  sections: TaskSections;
  rows: TaskRowRef[];
  /** The first list line shown: keep it as `SideState.start`. */
  start: number;
  /** Exactly `input.height` rows; none when the region is not shown. */
  panel: Row[];
}

function sectionsOf(side: SideState, input: SideInput): TaskSections {
  const raw = taskSections(input.state, { now: input.now, focusSid: input.sid, filter: side.list.filter });
  return applyFolds(raw, side.list.folds);
}

/** The region for one frame. */
export function sideFrame(side: SideState, input: SideInput): SideFrame {
  const placement = sidePlacement(input.width, side.setting, sideShown(side, input.width));
  const sections = sectionsOf(side, input);
  const rows = sectionRows(sections);
  if (placement.mode === "none") return { placement, sections, rows, start: side.start, panel: [] };
  const cursor = sideHasKeys(side) ? cursorIndex(side.list, rows) : -1;
  const room = placement.mode === "page" ? input.height : input.height - 1;
  const start = windowStart(side.start, rowLine(sections, cursor), listLineCount(sections), room);
  const panel = panelRows({
    sections,
    cursor,
    filter: side.list.filter,
    mode: placement.mode,
    width: placement.sideWidth,
    height: input.height,
    start,
    now: input.now,
    spinnerFrame: input.spinnerFrame,
    ascii: input.ascii,
    reducedMotion: input.reducedMotion,
    utcOffsetMin: input.utcOffsetMin,
  });
  return { placement, sections, rows, start, panel };
}

// ── keys ────────────────────────────────────────────────────────────────────

/** What the app runs after a key. */
export type SideAction =
  | { kind: "toast"; text: string }
  | { kind: "answer"; sid: string; askId: string; optionId: string }
  | { kind: "run"; command: VerbCommand };

export interface SideResult {
  side: SideState;
  action?: SideAction;
}

export interface SideContext {
  state: ViewState;
  /** The session on screen. */
  sid: string;
  /** The rows on display (`SideFrame.rows`). */
  rows: readonly TaskRowRef[];
  /** Rows PgUp and PgDn move. */
  page: number;
}

export const OTHER_SESSION = "that task is in another session (sessions are lane UX-S5)";
export const NO_VERBS = "nothing to do on this task";

function toast(side: SideState, text: string): SideResult {
  return { side, action: { kind: "toast", text } };
}

function taskOf(ctx: SideContext, sid: string, taskId: string): Task | undefined {
  const view = sessionView(ctx.state, sid);
  return view ? tableGet(view.tasks, taskId) : undefined;
}

/** Show the Thread of Task `taskId` of session `sid` (Enter in the list,
 * the `logs` verb): it replaces the Thread on screen and the list closes;
 * `askId` opens that Ask's card. A Task of another session is not entered
 * (switching sessions is lane UX-S5). */
export function enterSide(side: SideState, ctx: Pick<SideContext, "state" | "sid">, sid: string, taskId: string, askId?: string): SideResult {
  const view = sessionView(ctx.state, sid);
  if (!view || sid !== ctx.sid) return toast(side, OTHER_SESSION);
  const result = enterTask(side.path, view, taskId);
  if (result.toast !== undefined) return toast(side, result.toast);
  return { side: { ...side, open: false, focused: false, path: result.path, answering: askId } };
}

function focusAsk(side: SideState, ctx: SideContext, sid: string, askId: string): SideResult {
  if (sid !== ctx.sid) return toast(side, OTHER_SESSION);
  return { side: { ...side, open: false, focused: false, answering: askId } };
}

/** The viewer Enter opens for a Task (plan P7): a workflow run, or a step
 * of one, its DAG; a job its log. Undefined: the Task's child Thread. */
export function enterView(task: Pick<Task, "kind" | "external" | "parentId">): "dag" | "logs" | undefined {
  if (task.kind === "workflow") return "dag";
  if (task.kind === "step" && (typeof task.external?.runId === "string" || task.parentId?.startsWith("workflow:") === true)) return "dag";
  return task.kind === "job" ? "logs" : undefined;
}

/** Enter on a Running or Done row: a run, a step or a job opens its viewer
 * through the verb of the same name (`dag`, `logs`); any other Task, or a
 * row of Needs you (it has an Ask), its child Thread. */
function enterRow(side: SideState, ctx: SideContext, effect: Extract<ListEffect, { kind: "enter" }>): SideResult {
  const task = effect.askId === undefined && effect.sid === ctx.sid ? taskOf(ctx, effect.sid, effect.taskId) : undefined;
  const view = task ? enterView(task) : undefined;
  if (view === undefined) return enterSide(side, ctx, effect.sid, effect.taskId, effect.askId);
  return { side, action: { kind: "run", command: { kind: "view", view, taskId: effect.taskId } } };
}

function taskMenu(side: SideState, ctx: SideContext, sid: string, taskId: string): SideResult {
  const task = taskOf(ctx, sid, taskId);
  const menu = task ? openMenu(menuTitle(task), taskVerbs(task)) : null;
  if (!menu) return toast(side, NO_VERBS);
  return { side: { ...side, menu, menuTask: { sid, taskId } } };
}

/** `experiment`, `job 468124`: the Task's title, else its kind and id. */
export function menuTitle(task: Pick<Task, "kind" | "id" | "title">): string {
  return task.title !== "" ? task.title : `${task.kind} ${idTail(task.id)}`;
}

type EffectRunner = (side: SideState, ctx: SideContext, effect: ListEffect) => SideResult;

const EFFECTS: Readonly<Record<ListEffect["kind"], EffectRunner>> = {
  close: (side) => ({ side: { ...side, open: false, focused: false } }),
  enter: (side, ctx, effect) => enterRow(side, ctx, effect as Extract<ListEffect, { kind: "enter" }>),
  focusAsk: (side, ctx, effect) => {
    const { sid, askId } = effect as Extract<ListEffect, { kind: "focusAsk" }>;
    return focusAsk(side, ctx, sid, askId);
  },
  answer: (side, ctx, effect) => {
    const answer = effect as Extract<ListEffect, { kind: "answer" }>;
    // The answer goes out on this session's bridge: another session's Ask is not its to answer.
    return answer.sid === ctx.sid ? { side, action: answer } : toast(side, OTHER_SESSION);
  },
  menu: (side, ctx, effect) => {
    const { sid, taskId } = effect as Extract<ListEffect, { kind: "menu" }>;
    return taskMenu(side, ctx, sid, taskId);
  },
  toast: (side, _ctx, effect) => toast(side, (effect as Extract<ListEffect, { kind: "toast" }>).text),
};

function menuChord(side: SideState, menu: MenuState, chord: string, ctx: SideContext): SideResult {
  const result = menuKey(menu, chord);
  const closed: SideState = { ...side, menu: result.menu, menuTask: result.menu ? side.menuTask : null };
  if (result.run === undefined || !side.menuTask) return { side: closed };
  const task = taskOf(ctx, side.menuTask.sid, side.menuTask.taskId);
  if (!task) return toast(closed, "that task is no longer listed");
  const command = verbCommand(task, result.run);
  // `logs` shows the Task's Thread: entered here, with the Task's own session.
  // A job's log of this session is a viewer's (lane UX-S6b): it runs.
  const entered = command.kind === "view" && command.view === "logs" && !(side.menuTask.sid === ctx.sid && hasJobLog(task));
  if (entered) return enterSide(closed, ctx, side.menuTask.sid, task.id);
  return { side: closed, action: { kind: "run", command } };
}

/** A job, or a step that carries one: its `logs` is the job's log (lane
 * UX-S6b's log viewer), not a Thread. */
export function hasJobLog(task: Pick<Task, "kind" | "external">): boolean {
  return task.kind === "job" || (task.kind === "step" && typeof task.external?.jobId === "string");
}

/** Ctrl+G from the list: a card that opens is seen in the Thread, so the
 * list and its menu close; a toast (none, elsewhere) leaves them as they are. */
function gotoAskFromList(side: SideState, ctx: SideContext): SideResult {
  const result = nextAskSide(side, ctx.state, ctx.sid);
  if (result.side === side) return result;
  return { ...result, side: { ...result.side, open: false, focused: false, menu: null, menuTask: null } };
}

/**
 * One key while the list or its menu has the keys (`sideHasKeys`). Ctrl+G
 * stays global (plan 2.7): it closes the menu and the list and opens the
 * next Ask's card. The menu takes every other key while it is open; Ctrl+T
 * closes the list; any other key goes to `listKey` and its effect is run
 * here or handed back. A digit answer and the `logs` verb stay in the
 * session on screen (`OTHER_SESSION` for another one).
 */
export function sideKey(side: SideState, chord: string, ctx: SideContext): SideResult {
  if (chord === "ctrl+g") return gotoAskFromList(side, ctx);
  if (side.menu) return menuChord(side, side.menu, chord, ctx);
  if (chord === "ctrl+t") return { side: { ...side, open: false, focused: false } };
  const result = listKey(side.list, chord, { rows: ctx.rows, page: ctx.page });
  const next = result.list === side.list ? side : { ...side, list: result.list };
  return result.effect ? EFFECTS[result.effect.kind](next, ctx, result.effect) : { side: next };
}

/** Ctrl+T or `/tasks` while the composer has the keys: open the list,
 * with the keys (a list drawn without them takes them back). */
export function openSide(side: SideState): SideState {
  return side.open && side.focused ? side : { ...side, open: true, focused: true };
}

/** Esc in a child Thread: up one level. Undefined when the session's own
 * Thread is on screen (the Esc is not ours). */
export function leaveChild(side: SideState): SideState | undefined {
  if (side.path.taskIds.length === 0) return undefined;
  return { ...side, path: leaveTask(side.path), answering: undefined };
}

/** Ctrl+G: the next open Ask. Here: its card opens. Elsewhere or none: a
 * toast. */
export function nextAskSide(side: SideState, state: ViewState, sid: string): SideResult {
  const target = gotoAsk(state, side.answering, sid);
  if (target.kind !== "here") return toast(side, target.toast);
  return { side: { ...side, answering: target.askId } };
}

/** How an answer reaches the bridge: an approval's option id is the
 * decision; a question's option id is its text. Undefined for an Ask id of
 * another shape (a plan gate is answered in the Thread). */
export function askReply(askId: string, optionId: string):
  | { kind: "approval"; id: string; decision: "once" | "always" | "reject" }
  | { kind: "question"; id: string; answer: string }
  | undefined {
  const [kind, ...rest] = askId.split(":");
  const id = rest.join(":");
  if (id === "") return undefined;
  if (kind === "question") return { kind, id, answer: optionId };
  if (kind === "approval" && (optionId === "once" || optionId === "always" || optionId === "reject")) {
    return { kind, id, decision: optionId };
  }
  return undefined;
}
