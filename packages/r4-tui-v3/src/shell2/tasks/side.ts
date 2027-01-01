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
import { PLAN_AGENT_PREFIX, PLAN_KIND, PLAN_STEP_PREFIX, type TaskRowRef, type TaskSections, sectionRows, taskSections, taskVerbs } from "../../../../r4-console-core/src/tasks/index";
import { type Task, type ViewState, sessionView } from "../../../../r4-console-core/src/view/index";
import { tableGet } from "../../../../r4-console-core/src/view/state";
import { idTail, verbCommand } from "../menu/actions";
import { KEEP_ID, answeredVerb, commandQuestion, confirmMenu } from "../menu/confirm";
import { menuKey, openMenu } from "../menu/model";
import type { MenuState, VerbCommand } from "../menu/types";
import { applyFolds } from "./folds";
import { NO_VERBS, PLAN_RECORD_HINT, cursorIndex, initialList, listKey } from "./list-state";

export { PLAN_RECORD_HINT };
import { detailLines, detailRoom } from "./detail";
import { detailRows, headRows, panelRows } from "./panel";
import { type SideMenuPlace, withSideMenu } from "./side-menu";
import { sidePlacement } from "./placement";
import { ALL_WORD, type ScopeNote, type TaskScope, applyScope, foreignRoot, lineage, splitScope } from "./scope";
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
  /** With `answering`: the standing grant whose digit was pressed in the
   * list. The card opens on that grant's own question (2026-12-30). */
  granting?: string;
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
  /** The session's project and what is known of each Task's (`scope.ts`,
   * 2026-12-25); absent: every row is listed and no scope is named. */
  scope?: TaskScope;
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
  /** The scope the list names; absent: the session has no project. */
  scope?: ScopeNote;
}

function sectionsOf(side: SideState, input: SideInput): { sections: TaskSections; scope?: ScopeNote } {
  const { all, words } = splitScope(side.list.filter);
  const raw = taskSections(input.state, { now: input.now, focusSid: input.sid, filter: words });
  const folded = (sections: TaskSections): TaskSections => applyFolds(sections, side.list.folds);
  if (input.scope === undefined || input.scope.project === "") return { sections: folded(raw) };
  if (all) return { sections: folded(raw), scope: { all, hidden: 0 } };
  const { sections, hidden } = applyScope(raw, input.scope, input.state);
  return { sections: folded(sections), scope: { all, hidden } };
}

/** The region for one frame. */
export function sideFrame(side: SideState, input: SideInput): SideFrame {
  const placement = sidePlacement(input.width, side.setting, sideShown(side, input.width));
  const { sections, scope } = sectionsOf(side, input);
  const rows = sectionRows(sections);
  if (placement.mode === "none") return { placement, sections, rows, start: side.start, panel: [], scope };
  const cursor = sideHasKeys(side) ? cursorIndex(side.list, rows) : -1;
  // The focused row's detail takes the region's last rows (2026-12-24).
  const listWide = placement.mode === "page" ? placement.sideWidth : placement.sideWidth - 1;
  const detail = detailRoom(input.height) === 0 ? [] : detailLines(rows[cursor], listWide, input.utcOffsetMin, input.now);
  const room = input.height - headRows({ mode: placement.mode, scope }) - detailRows({ detail }, input.height);
  const start = windowStart(side.start, rowLine(sections, cursor), listLineCount(sections), room);
  const panel = panelRows({
    sections,
    scope,
    detail,
    cursor,
    focused: sideHasKeys(side),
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
  return { placement, sections, rows, start, panel: menuInColumn(side, panel, { mode: placement.mode, width: placement.sideWidth, row: rowLine(sections, cursor) - start, head: headRows({ mode: placement.mode, scope }), ascii: input.ascii }), scope };
}

/** A drawer's or a dock's panel with the open verb menu under the selected
 * row (2026-12-30, rubric-28; `side-menu.ts`). A page draws the menu over
 * its prompt row (`side-screen.ts`). */
function menuInColumn(side: SideState, panel: Row[], at: SideMenuPlace & { mode: SideMode }): Row[] {
  if (side.menu === null || at.mode === "page") return panel;
  return withSideMenu(panel, side.menu, { ...at, row: at.row < 0 ? -1 : at.row + at.head });
}

/**
 * The Tasks whose details matter most to who looks at the list, most first
 * (2026-12-25, audit WJ-22): the selected row, then the rows on screen, each
 * with the Tasks above it (a step's detail is its run's). `[]` while the
 * list is not drawn.
 */
export function pollFocus(side: SideState, frame: SideFrame, state: ViewState): string[] {
  if (frame.placement.mode === "none") return [];
  const last = frame.start + frame.panel.length;
  const onScreen = frame.rows.filter((_ref, index) => {
    const line = rowLine(frame.sections, index);
    return line >= frame.start && line < last;
  });
  const cursor = frame.rows[cursorIndex(side.list, frame.rows)];
  const rows = cursor === undefined ? onScreen : [cursor, ...onScreen];
  return [...new Set(rows.flatMap((ref) => (ref.node ? lineage(state, ref.sid, ref.node.task.id) : [])))];
}

// ── keys ────────────────────────────────────────────────────────────────────

/** What the app runs after a key. */
export type SideAction =
  | { kind: "toast"; text: string }
  | { kind: "answer"; sid: string; askId: string; optionId: string }
  | { kind: "run"; command: VerbCommand }
  /** Enter on a Task that has a detail viewer (2026-12-24): the mount opens
   * it, or the Task's Thread when it has no viewers. */
  | { kind: "detail"; taskId: string };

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

// 2026-12-24: the toast named a development lane; it says what to do.
export const OTHER_SESSION = "that task is in another session: switch to that session to open it";

export { NO_VERBS };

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

function grantAsk(side: SideState, askId: string, optionId: string): SideResult {
  return { side: { ...side, open: false, focused: false, answering: askId, granting: optionId } };
}

/** The viewer Enter opens for a Task (plan P7): a workflow run, or a step
 * of one, its DAG; a job its log. Undefined: the Task's child Thread. */
export function enterView(task: Pick<Task, "kind" | "external" | "parentId">): "dag" | "logs" | undefined {
  if (task.kind === "workflow") return "dag";
  if (task.kind === "step" && (typeof task.external?.runId === "string" || task.parentId?.startsWith("workflow:") === true)) return "dag";
  return task.kind === "job" ? "logs" : undefined;
}

const DETAIL_KINDS: ReadonlySet<string> = new Set(["teamup", "role", "loop", "iteration"]);

/** A Task whose Enter is a detail viewer, not a child Thread (2026-12-24,
 * audit TEAM-1, LOOP-1, PRUN-3): a team-up, a role, a loop, an iteration, a
 * plan run and its agents have no turns, so their Thread was an empty page.
 * A real sub-agent (it has turns) keeps its Thread. */
export function hasDetail(task: Pick<Task, "kind" | "id">): boolean {
  return DETAIL_KINDS.has(task.kind) || task.id.startsWith(PLAN_AGENT_PREFIX);
}

/** The plan of record's node or one of its steps (a Task, not the plan
 * gate of the Thread, which has an Ask and is answered there). */
export function isPlanRecord(task: Pick<Task, "kind" | "id">): boolean {
  return task.kind === PLAN_KIND || task.id.startsWith(PLAN_STEP_PREFIX);
}

/** Enter on a Running or Done row: a run, a step or a job opens its viewer
 * through the verb of the same name (`dag`, `logs`); a team-up, a role, a
 * loop, an iteration or a plan run its detail viewer; any other Task, or a
 * row of Needs you (it has an Ask), its child Thread. */
function enterRow(side: SideState, ctx: SideContext, effect: Extract<ListEffect, { kind: "enter" }>): SideResult {
  const task = effect.askId === undefined && effect.sid === ctx.sid ? taskOf(ctx, effect.sid, effect.taskId) : undefined;
  if (task && hasDetail(task)) return { side, action: { kind: "detail", taskId: effect.taskId } };
  if (task && isPlanRecord(task)) return toast(side, PLAN_RECORD_HINT);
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
    if (answer.sid !== ctx.sid) return toast(side, OTHER_SESSION);
    // 2026-12-30 (UX review, decision D1): a standing grant is never one
    // digit away. Its card opens instead, on the question that asks for it
    // once more (`granting`): Enter confirms there, Esc shows the choices.
    if (isStandingAnswer(answer.askId, answer.optionId)) return grantAsk(side, answer.askId, answer.optionId);
    return { side, action: answer };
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
  if (result.run === undefined || result.run === KEEP_ID || !side.menuTask) return { side: closed };
  const task = taskOf(ctx, side.menuTask.sid, side.menuTask.taskId);
  if (!task) return toast(closed, "that task is no longer listed");
  const verb = answeredVerb(result.run);
  const command = verbCommand(task, verb.id);
  // 2026-12-25: a verb that cannot be taken back is asked about first, as
  // in the Task's viewer (`menu/confirm.ts`).
  const question = verb.confirmed ? undefined : commandQuestion(command);
  if (question !== undefined) return { side: { ...side, menu: confirmMenu(question, labelled(menu, verb.id)) } };
  if (entersThread(command, task, side.menuTask.sid === ctx.sid)) return enterSide(closed, ctx, side.menuTask.sid, task.id);
  return { side: closed, action: { kind: "run", command } };
}

/** The item `id` of the menu it was chosen in. */
function labelled(menu: MenuState, id: string): { id: string; label: string } {
  return { id, label: menu.items.find((item) => item.id === id)?.label ?? id };
}

/** `logs` shows the Task's Thread: entered here, with the Task's own session.
 * A job's log of this session is a viewer's (lane UX-S6b): it runs. So does
 * the log of a Task with a detail viewer (2026-12-24, audit D1): its Thread
 * has no turns. */
function entersThread(command: ReturnType<typeof verbCommand>, task: Task, sameSession: boolean): boolean {
  if (command.kind !== "view" || command.view !== "logs") return false;
  return !(sameSession && (hasJobLog(task) || hasDetail(task)));
}

/** A job, a workflow run, or a step of either (2026-12-25: the run's own log,
 * `runlog`): its `logs` is the job's log (lane
 * UX-S6b's log viewer), not a Thread. */
export function hasJobLog(task: Pick<Task, "kind" | "external" | "parentId">): boolean {
  if (task.kind === "job" || task.kind === "workflow") return true;
  return task.kind === "step" && (typeof task.external?.jobId === "string" || task.parentId?.startsWith("workflow:") === true);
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

/**
 * The list open with the cursor on Task `taskId` of the session on screen
 * (2026-12-24, audit TEAM-11, D10: `/teamup status <id>` and its kin opened
 * Tasks with nothing selected). The filter is cleared and the folds above
 * the Task are opened, so its row is on the list; a Task of another
 * project puts `all:` in the filter (2026-12-25). Undefined when the
 * session has no such Task: the caller says so.
 */
export function selectTask(side: SideState, ctx: Pick<SideContext, "state" | "sid"> & { scope?: TaskScope }, taskId: string): SideState | undefined {
  const view = sessionView(ctx.state, ctx.sid);
  if (!view || !tableGet(view.tasks, taskId)) return undefined;
  const folds = { ...side.list.folds };
  for (let up = tableGet(view.tasks, taskId)?.parentId, n = 0; up !== undefined && n < 32; up = tableGet(view.tasks, up)?.parentId, n += 1) {
    folds[`task:${ctx.sid}:${up}`] = false;
  }
  const foreign = ctx.scope !== undefined && foreignRoot(ctx.scope, ctx.state, ctx.sid, taskId) !== undefined;
  return { ...openSide(side), list: { cursor: `task:${ctx.sid}:${taskId}`, filter: foreign ? ALL_WORD : "", folds } };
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

/** `always` of an approval answers the later Asks of that tool too. */
export function isStandingAnswer(askId: string, optionId: string): boolean {
  return askId.startsWith("approval:") && optionId === "always";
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
