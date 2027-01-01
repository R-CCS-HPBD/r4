/**
 * One frame of shell2 as rows by region (plan section 2.2): header, Thread,
 * live line, dock, composer, footer. Every row comes from the core's
 * `renderLines`, so the terminal shows what the text goldens and the web
 * tests show. Pure: the same input gives the same rows.
 *
 * The composer region is the core's one row of an empty composer, a place
 * holder: on the terminal the composer component draws itself there
 * (composer-seam.ts), and `composerRows` says how tall it is.
 *
 * The shell adds one thing the core does not have yet: a scroll offset.
 * `renderLines` shows the tail of the Thread; scrolled up, the Thread region
 * is a window of the same rows further back.
 */

import {
  type RecentSession,
  type Region,
  type Row,
  type ThreadUi,
  liveLine,
  makeCtx,
  SEP,
  pad,
  HELP_KEY,
  pageFooterRow,
  renderLines,
  rowText,
  span,
  threadRows,
} from "../../../../r4-console-core/src/render/index";
import { type ChromeFacts, type ChromeUi, toastOverflow } from "../../../../r4-console-core/src/render/chrome";
import { attention, sessionAttention } from "../../../../r4-console-core/src/tasks/index";
import { type SessionView, type ViewState, turnsOf } from "../../../../r4-console-core/src/view/index";
import { type DockFace, dockFaceRows, dockFooterKeys, dockRoom, placeDock } from "../dock";
import { KEY, helpKey } from "../keys-vocab";
import { type ObjectControllerState, type ObjectSelection, initialObjectState, updateObjectSelection } from "../objects";
import { type StatuslineContext, refreshStatusline } from "../../lib/statusline";
import { activeAccount, activeCredential } from "./account";
import { SHELL_VERSION } from "../brand";
import { activeGlyphOptions } from "../settings/active";
import { localExpand } from "../thread/local-rows";
import { type NavState, noticeExceptions, toastAt } from "./nav";
import { AUTOPILOT_MARK, autopilotMark } from "./mode-notice";
import { AGENT_STOPPED, AGENT_STOPPED_KEYED, AGENT_STOPPED_NARROW, OFFLINE } from "./status-words";
import { withWelcomeStatus } from "./welcome";

export interface ScreenInput {
  /** The view as it is drawn: the app hands in `withLocalRows(view)`
   * (`thread/local-rows.ts`), the session's view with the rows only this
   * shell knows (what the user answered, the result of a `!command`). */
  view: SessionView;
  /** The reducer frame behind `view`, including sessions retained after a
   * switch. The header sums its attention; without it the header reads
   * `view` alone. */
  state?: ViewState;
  width: number;
  height: number;
  /** The clock (epoch ms): a 1 Hz timer in the app drives it. */
  now: number;
  spinnerFrame: number;
  nav: NavState;
  /** Rows the composer component takes, as the shell measured it (default
   * 1). The composer draws itself; the Thread gets what is left. */
  composerRows?: number;
  queued: readonly string[];
  liveTokens?: number;
  exceptions: readonly string[];
  /** The dock of lane UX-S3 (`DockController.face`). Given: the dock region
   * is drawn from it (`../dock/render.ts`) under the dock cap, and the
   * footer names its keys. Absent: the core draws its own dock. */
  dock?: DockFace;
  /** The child Thread on screen (lane UX-S4): the core draws that Task's
   * turns, the breadcrumb and the read-only composer row. */
  taskId?: string;
  /** The Ask whose card the core draws open, when no `dock` is given (the
   * dock of lane UX-S3 says which card is open itself). */
  answering?: string;
  /** The footer keys of the focus (the Tasks list, its verb menu): they win
   * over the dock's; default: the dock's, else derived from the view. */
  keys?: readonly string[];
  /** "Recent in <project>" on the idle screen (lane UX-S5,
   * `sessions/recent.ts`); the core draws it while the session has no turn. */
  recent?: readonly RecentSession[];
  /** The app's one Thread-object state, scoped to this session and Task.
   * Focus and disclosure go through the core's existing ThreadUi fields. */
  objects?: ObjectControllerState;
  /** Minutes east of UTC for every `hh:mm` on screen (`localOffsetMin`).
   * Absent: UTC, which is what a test wants and what a user must never see. */
  tzOffsetMin?: number;
  /** The `/statusline` footer segment. Absent: the module cache
   * (`statuslineSegment`), which a lazy timer keeps fresh. */
  statusline?: string;
  /** The Side region has the keys (lane L4 may fill it; unused here). */
  sideFocused?: boolean;
  /** What the fixed rows show beside the view (`SessionRuntime.chrome`,
   * 2026-12-24): the context's tokens, who granted autopilot, a running
   * `!command`. */
  chrome?: ChromeFacts;
}

// ── /statusline ─────────────────────────────────────────────────────────────

/** How often the user's `/statusline` command runs: the classic status
 * bar's 5 s (`layout/status-bar.tsx`; review F10: it is the user's own
 * command, every second was too often). The app's clock repaint shows it. */
export const STATUSLINE_TICK_MS = 5000;

let statusText = "";
let statusTimer: ReturnType<typeof setInterval> | undefined;
let statusCtx: StatuslineContext = { model: "", project: "", session: "", permission: "" };

function refreshStatus(): void {
  void refreshStatusline(statusCtx).then((text) => {
    statusText = text;
  });
}

/** The first stdout line of the user's `/statusline` command ("" with
 * none): read from a module cache. The first read starts the timer that
 * fills it (`src/lib/statusline.ts`, single-flight, 2 s timeout); no file,
 * no process. The timer never keeps the process alive. */
export function statuslineSegment(view: SessionView): string {
  const { model, project, id, mode } = view.session;
  statusCtx = { model, project, session: id, permission: mode };
  if (statusTimer === undefined) {
    refreshStatus();
    statusTimer = setInterval(refreshStatus, STATUSLINE_TICK_MS);
    statusTimer.unref?.();
  }
  return statusText;
}

/** Stop the timer and forget the cache (the app on unmount, review F10; tests). */
export function resetStatusline(): void {
  if (statusTimer !== undefined) clearInterval(statusTimer);
  statusTimer = undefined;
  statusText = "";
}

/** The footer exception of a console started with no backend
 * (`state/runtime.ts`: `offline`). */
function isOffline(input: ScreenInput): boolean {
  return input.exceptions.some((text) => text.startsWith(OFFLINE));
}

/** The first screen with the row that says how the console is connected
 * (`welcome.ts`). Only a Thread nobody has talked in shows the welcome. */
function welcomeThread(input: ScreenInput, thread: Row[]): Row[] {
  if (turnsOf(input.view).some((turn) => !turn.id.startsWith("note-"))) return thread;
  const ctx = makeCtx(input.view, width(input), threadUi(input));
  return withWelcomeStatus(thread, ctx, { offline: isOffline(input), credential: activeCredential(), account: activeAccount(), project: input.view.session.project });
}

/** The R4 logo and version on the idle welcome (`brand.ts` of the core),
 * the offline row, and the `/statusline` segment of the footer. The logo
 * is on every empty Thread with room for it, work running or not (review
 * R7, 2026-12-04: a researcher with a live job saw it never); the core
 * drops it when the welcome's own rows (Recent, work) need the room. */
function brandUi(input: ScreenInput): Pick<ThreadUi, "brand" | "offline" | "statusline" | "account"> {
  const statusline = input.statusline ?? statuslineSegment(input.view);
  const account = activeAccount();
  return {
    brand: { version: SHELL_VERSION },
    ...(account === "" ? {} : { account }),
    ...(isOffline(input) ? { offline: true } : {}),
    ...(statusline === "" ? {} : { statusline }),
  };
}

/** Minutes east of UTC of this host at `ms`: what turns a wire time into
 * the clock on the user's wall. The one place shell2 reads the time zone. */
export function localOffsetMin(ms: number): number {
  const offset = -new Date(ms).getTimezoneOffset();
  return Number.isFinite(offset) ? offset : 0;
}

/** Selection metadata travels with spreads of a Screen, but is not a region. */
export const OBJECT_SELECTION: unique symbol = Symbol("shell2.object-selection");
export const OBJECT_THREAD_ROWS: unique symbol = Symbol("shell2.object-thread-rows");
/** The composer region holds a pane's own prompt row (`pane.ts`): the
 * layout draws it and hides the composer component. */
export const PANE_PROMPT: unique symbol = Symbol("shell2.pane-prompt");

export type Screen = Record<Region, Row[]> & {
  /** Selection derived from this actual base frame, before page/side output. */
  [OBJECT_SELECTION]?: ObjectSelection;
  /** The cached full rows behind that selection (not cropped rows). */
  [OBJECT_THREAD_ROWS]?: readonly Row[];
  [PANE_PROMPT]?: boolean;
};

/** The smallest screen the shell lays out; a smaller terminal is drawn as this. */
export const MIN_WIDTH = 20;
export const MIN_HEIGHT = 4;

function emptyScreen(): Screen {
  return { header: [], thread: [], live: [], dock: [], composer: [], footer: [] };
}

/** After a failed turn the core names `. retry · edit · details`, the
 * verbs of the turn. The composer has the keys then, and `.` there types
 * a dot, so the footer names the way to those verbs: Tab on the empty
 * composer (or Ctrl+Up with a draft) puts the focus on the Thread's last
 * object, the failed turn, where `.` lists retry, edit and details
 * (`menu/model.ts` `turnVerbs`). Enter on the empty composer is the short
 * way: it sends the failed turn again (lane chat's `enterEmpty` in
 * `app.tsx`, keys audit row 5). 2026-12-24, chat audit section C item 3:
 * the footer named `^O details` alone and a comment here said the Thread
 * had no focus of its own, which stopped being true with `objects/`. */
function footerKeys(input: ScreenInput): { keys?: readonly string[] } {
  // The agent process ended: Enter restarts it, and retries nothing
  // (2026-12-30, rubric-13: the footer said `enter retry` then). The key
  // is named with the exception (`threadWord`).
  if (input.exceptions.includes(AGENT_STOPPED)) return { keys: [KEY.details] };
  return turnsOf(input.view).at(-1)?.status === "failed" ? { keys: [KEY.retryLast, KEY.tabThread, KEY.details] } : {};
}

/** The keys of the dock's face in the widest wording the footer row of
 * `ui` shows whole (`keysFit`); in the ASCII set Enter stays a word. */
function dockKeys(input: ScreenInput, ui: ChromeUi): string[] | undefined {
  return input.dock ? dockFooterKeys(input.dock, keysFit(input, ui), activeGlyphOptions().ascii === true) : undefined;
}

/** The footer keys of what has the keys: the Tasks list or its menu
 * (`keys`), else the dock's card, else the view's. */
function focusKeys(input: ScreenInput, ui: ChromeUi): { keys?: readonly string[] } {
  const keys = input.keys ?? dockKeys(input, ui);
  return keys ? { keys } : footerKeys(input);
}

/** Does the footer row of `ui` name every one of its keys? The core
 * decides what a narrow row drops (`pageFooterRow`), so it is asked. */
function namesKeys(input: ScreenInput, ui: ChromeUi): boolean {
  const row = rowText(pageFooterRow(makeCtx(input.view, width(input), ui)));
  return (ui.keys ?? []).every((key) => row.includes(key));
}

/** `namesKeys` for a set of keys, with no toast: the wording must not
 * change while a hint shows. UX review 2026-12-30: at 50 columns a card's
 * footer kept the model and lost `1-3 or ↑↓ enter`. */
function keysFit(input: ScreenInput, ui: ChromeUi): (keys: readonly string[]) => boolean {
  const { toast: _toast, ...quiet } = ui;
  return (keys) => namesKeys(input, { ...quiet, keys: [...keys] });
}

/** An open card has the keys and the footer names them (not the Tasks
 * list's or a menu's `keys`). */
function cardHasKeys(input: ScreenInput): boolean {
  return input.keys === undefined && input.dock?.mode === "card";
}

/** The rows `renderLines` lays out. It reserves one row for an empty
 * composer; a composer that is taller takes its extra rows from here. */
function coreHeight(input: ScreenInput): number {
  const extra = Math.max(1, input.composerRows ?? 1) - 1;
  return Math.max(MIN_HEIGHT, Math.max(MIN_HEIGHT, input.height) - extra);
}

function scopedObjects(input: ScreenInput): ObjectControllerState {
  const current = input.objects;
  if (current && current.sid === input.view.session.id && current.taskId === input.taskId) return current;
  return initialObjectState(input.view.session.id, input.taskId);
}

/** The help key of the footer (`keys-vocab.ts`, rule 5): `? help` while
 * the composer has the keys; `f1 help` while a list, a viewer, a Thread
 * object (`keys`) or an open card has them, where `?` is typed text. */
function helpUi(input: ScreenInput): { help?: string } {
  const elsewhere = input.keys !== undefined || input.dock?.mode === "card";
  return elsewhere ? { help: helpKey("typing") } : {};
}

/** A toast that fits the footer row but pushes a card's keys off it gets
 * a row of its own (review of slice 1, 2026-12-30: at 80 columns `the card
 * just appeared: …` left the screen naming no key that answers; at 60 the
 * toast wrapped above and the keys stayed, so the wide layout was the
 * worse one). None for a toast that leaves the keys where they are. */
function cardToastRows(input: ScreenInput, ui: ChromeUi): Row[] {
  if (!cardHasKeys(input) || namesKeys(input, ui)) return [];
  const toast = (ui.toast ?? "").replace(/\s+/gu, " ").trim();
  return [{ region: "footer", spans: [pad(1), span(toast)] }];
}

/** The rows of a toast the footer row cannot hold whole (core
 * `toastOverflow`, 2026-12-24) or cannot hold beside a card's keys; none
 * on a screen too short to spare them. */
function toastRows(input: ScreenInput, ui: ChromeUi): Row[] {
  if (!ui.toast) return [];
  const over = toastOverflow(makeCtx(input.view, width(input), ui));
  const rows = over.length > 0 ? over : cardToastRows(input, ui);
  return sparesRows(input, ui.height ?? 0, rows.length) ? rows : [];
}

/** Below this many rows of frame a long toast is cut, not wrapped. */
const TOAST_WRAP_MIN_HEIGHT = 10;
/** The fewest rows of frame left beside a wrapped toast while the composer
 * (its command list, a tall draft) has the rest of the screen. */
const TOAST_WRAP_MIN_FRAME = 6;

/** Whether `rows` rows of toast can be drawn above the footer. The frame is
 * the screen less the composer's extra rows: when it is short only because
 * the composer is tall, the toast is still wrapped (2026-12-31: at 40x16,
 * under the six-row command list, `no command /hlep · did you mean /help?`
 * was cut before the suggestion). */
function sparesRows(input: ScreenInput, frame: number, rows: number): boolean {
  if (frame - rows >= TOAST_WRAP_MIN_HEIGHT) return true;
  return frame - rows >= TOAST_WRAP_MIN_FRAME && input.height - rows >= TOAST_WRAP_MIN_HEIGHT;
}

/** Below this many rows of frame the card's keys get no row of their own
 * (a header, the smallest card, the composer and the footer need them). */
const KEYS_ROW_MIN_HEIGHT = 8;

/** The last resort of decision D1 ("every key that answers a card is named
 * at every size"): when the footer row has no room for even the fewest
 * words (36 columns in chat mode, 40 with the longer `autopilot`, more
 * with a footer exception), the keys are drawn above it: on one row, or a
 * row for each key when one row cannot hold them. None while the footer
 * names them, and none unless a card has the keys. */
function cardKeysRows(input: ScreenInput, ui: ChromeUi, taken: number): Row[] {
  const keys = ui.keys ?? [];
  const { toast: _toast, ...quiet } = ui;
  if (!cardHasKeys(input) || keys.length === 0 || namesKeys(input, quiet)) return [];
  const one = keys.join(SEP);
  const texts = one.length + 2 <= width(input) ? [one] : keys;
  if ((ui.height ?? 0) - taken - texts.length < KEYS_ROW_MIN_HEIGHT) return [];
  return texts.map((text): Row => ({ region: "footer", spans: [pad(1), span(text, "dim")] }));
}

/** The rows drawn above the footer row, which the frame gives up: a toast
 * that does not fit the row, then a card's keys that do not either. */
function aboveFooter(input: ScreenInput, ui: ChromeUi): { toast: Row[]; keys: Row[] } {
  const toast = toastRows(input, ui);
  return { toast, keys: cardKeysRows(input, ui, toast.length) };
}

/** The UI state `renderLines` takes, from the shell's own state. A toast
 * too long for the footer row is not in it: `composeScreen` draws it as
 * rows above the footer, which the frame gives up (`height`); so it does
 * the keys of a card the footer row cannot name. */
export function threadUi(input: ScreenInput): ChromeUi {
  const ui = baseUi(input);
  const above = aboveFooter(input, ui);
  const rows = above.toast.length + above.keys.length;
  if (rows === 0) return ui;
  const { toast: _toast, ...rest } = ui;
  return { ...(above.toast.length > 0 ? rest : ui), height: (ui.height ?? MIN_HEIGHT) - rows };
}

/** The fields of the UI state that are there only when the shell has them. */
function optionalUi(input: ScreenInput): Partial<ChromeUi> {
  const given = <K extends keyof ChromeUi>(key: K, value: ChromeUi[K] | undefined): Partial<ChromeUi> => (value === undefined ? {} : { [key]: value });
  return {
    ...given("chrome", input.chrome),
    ...given("tzOffsetMin", input.tzOffsetMin),
    ...given("taskId", input.taskId),
    ...given("answering", input.answering),
    ...given("liveTokens", input.liveTokens),
    ...given("recent", input.recent),
  };
}

/** The toast on screen now, else the mode warning that stays. */
function toastUi(input: ScreenInput, toast: string): Partial<ChromeUi> {
  const shown = toast || input.nav.notice;
  return shown === "" ? {} : { toast: shown };
}

/** The rows that are drawn open: the user's own choices (`objects`) over
 * the local rows that start open (the output of a `!command`,
 * `thread/local-rows.ts`). */
function expandUi(input: ScreenInput, objects: ObjectControllerState | undefined): Pick<ChromeUi, "expand"> {
  const local = localExpand(input.view, input.taskId);
  if (objects === undefined) return Object.keys(local).length === 0 ? {} : { expand: local };
  return { expand: { ...local, ...objects.expand } };
}

/** The session's exceptions. While a card has the keys the autopilot mark
 * is left out: the card is the one thing that asks, and at 40 columns the
 * mark took the row from the keys that answer it (2026-12-30). */
function sessionExceptions(input: ScreenInput): readonly string[] {
  if (cardHasKeys(input)) return input.exceptions.filter((one) => one !== AUTOPILOT_MARK);
  return input.exceptions.map((one) => threadWord(input, one));
}

/** One exception as the Thread's footer words it: a narrow row gets the
 * short autopilot mark, so `? help` keeps its place; a stopped agent is
 * said with the key that restarts it while the composer has the keys. */
function threadWord(input: ScreenInput, one: string): string {
  if (one === AUTOPILOT_MARK) return autopilotMark(width(input));
  return one === AGENT_STOPPED && input.keys === undefined ? AGENT_STOPPED_KEYED : one;
}

/** How a stopped agent is worded on the Thread's footer, widest first:
 * the word, and whether the notice counter stands beside it. The narrow
 * ones leave the counter out: the notice not looked at yet is, as a rule, the
 * one that said the agent stopped, which the word says already. */
const STOPPED_WORDINGS: ReadonlyArray<{ word: string; notices: boolean }> = [
  { word: AGENT_STOPPED_KEYED, notices: true },
  { word: AGENT_STOPPED_NARROW[0] as string, notices: true },
  { word: AGENT_STOPPED_NARROW[0] as string, notices: false },
  ...AGENT_STOPPED_NARROW.slice(1).map((word) => ({ word, notices: false })),
];

/** The footer's exceptions with the stopped agent worded as `wording`. */
function stoppedExceptions(ui: ChromeUi, wording: (typeof STOPPED_WORDINGS)[number]): string[] {
  const kept = (ui.exceptions ?? []).filter((one) => wording.notices || !/ notices?$/u.test(one));
  return kept.map((one) => (one === AGENT_STOPPED_KEYED ? wording.word : one));
}

/** While the agent is stopped and the composer has the keys: the widest
 * wording whose footer row still ends with the help key (the core decides
 * what a narrow row drops, so it is asked; with no toast, so the wording
 * does not change while a hint shows). Review of 2026-12-31: the 35
 * characters of the long wording pushed `? help` off 60 and 40 columns. */
function stoppedUi(input: ScreenInput, ui: ChromeUi): ChromeUi {
  if (!(ui.exceptions ?? []).includes(AGENT_STOPPED_KEYED)) return ui;
  // The help key named by the client: the core then drops the model
  // before the keys (`footerOrder`), which is the order wanted here.
  const named: ChromeUi = { ...ui, help: ui.help ?? HELP_KEY };
  const { toast: _toast, ...quiet } = named;
  const variants = STOPPED_WORDINGS.map((wording) => stoppedExceptions(ui, wording));
  const keepsHelp = (exceptions: string[]): boolean => rowText(pageFooterRow(makeCtx(input.view, width(input), { ...quiet, exceptions }))).includes(named.help as string);
  return { ...named, exceptions: variants.find(keepsHelp) ?? (variants.at(-1) as string[]) };
}

function baseUi(input: ScreenInput): ChromeUi {
  const toast = toastAt(input.nav, input.now);
  const counts = input.state === undefined ? sessionAttention(input.view) : attention(input.state, input.view.session.id);
  const objects = input.objects === undefined ? undefined : scopedObjects(input);
  const ui: ChromeUi = {
    // Lane UX-S7: the ASCII set and the static running mark, when set.
    ...activeGlyphOptions(),
    now: input.now,
    attention: counts,
    height: coreHeight(input),
    spinnerFrame: input.spinnerFrame,
    detail: input.nav.detail,
    ...(objects === undefined ? {} : { focus: objects.focusId }),
    ...expandUi(input, objects),
    input: "",
    queued: input.queued,
    // Warnings and errors not looked at yet follow the session's own
    // exceptions (audit G12); the core orders and fits them.
    exceptions: [...sessionExceptions(input), ...noticeExceptions(input.nav, toast !== "")],
    ...helpUi(input),
    ...optionalUi(input),
    ...toastUi(input, toast),
    ...brandUi(input),
  };
  return stoppedUi(input, { ...ui, ...focusKeys(input, ui) });
}

function width(input: ScreenInput): number {
  return Math.max(MIN_WIDTH, input.width);
}

/** Every row of the Thread, not cut to the screen. */
function wholeThread(input: ScreenInput): Row[] {
  // `threadRows` never cuts to the height; the one thing in it that reads
  // the height is the R4 logo's budget (core `brand.ts`), which must judge
  // the screen the rows go on (the dock path draws these rows).
  return threadRows(makeCtx(input.view, width(input), threadUi(input)));
}

/** How far up the Thread can scroll: its rows that do not fit the region. */
export function maxScroll(input: ScreenInput): number {
  const room = composeScreen({ ...input, nav: { ...input.nav, scroll: 0 } }).thread.length;
  return Math.max(0, wholeThread(input).length - room);
}

/** The Thread region `scroll` rows above its tail. */
function scrolled(input: ScreenInput, room: number, all: Row[]): Row[] {
  const end = Math.max(room, all.length - input.nav.scroll);
  return all.slice(Math.max(0, end - room), end);
}

/** The dock of lane UX-S3 in place of the core's own: as many rows as the
 * dock cap allows (`dockRoom`: a card that asks about more than half the
 * screen shows takes rows from the Thread), and the Thread cut to what is
 * left of the same frame. */
function withDock(input: ScreenInput, face: DockFace, screen: Screen, thread: Row[]): void {
  const ui = threadUi(input);
  const fixed = screen.header.length + screen.live.length + screen.composer.length + screen.footer.length;
  const ctx = makeCtx(input.view, width(input), ui);
  const rows = dockFaceRows(face, ctx, dockRoom(face, ctx, ui.height ?? MIN_HEIGHT, fixed));
  const placed = placeDock({ thread: screen.thread, dock: screen.dock }, thread, rows, ui.focus);
  screen.thread = placed.thread;
  screen.dock = placed.dock;
}

/** The footer of an idle Thread scrolled `below` rows up: `12 new ↓` and
 * the keys that scroll, unless something else has the keys and names its
 * own. Not `end follow`: End goes to the tail only while the draft is
 * empty (with a draft it moves the cursor), and this row cannot tell. */
function scrolledFooter(input: ScreenInput, below: number): Row {
  const ui = threadUi(input);
  const keys = input.keys ?? dockKeys(input, ui) ?? [KEY.pageScroll];
  return pageFooterRow(makeCtx(input.view, width(input), { ...ui, keys, newBelow: below }));
}

/** The Thread region further back, and how many rows are below it: on the
 * live line while a turn runs; with no turn there is no live line to say
 * it (audit G26, 2026-12-24), so the footer does, with the key back down. */
function scrollUp(input: ScreenInput, screen: Screen, all: Row[]): void {
  const below = Math.min(Math.max(0, input.nav.scroll), Math.max(0, all.length - screen.thread.length));
  if (below > 0 && screen.live.length > 0) {
    screen.live = liveLine(makeCtx(input.view, width(input), { ...threadUi(input), newBelow: below }));
  }
  if (below > 0 && screen.live.length === 0) screen.footer = [scrolledFooter(input, below)];
  const window = scrolled(input, screen.thread.length, all);
  if (window.length === screen.thread.length) screen.thread = window;
}

/** The core's words for the key that stops a running turn. */
const ESC_STOP = /esc esc (?=stop)/u;
/** `^C`, the key of `KEY.stopTurn`. */
const STOP_KEY = KEY.stopTurn.slice(0, KEY.stopTurn.indexOf(" "));

/** One live row with `esc esc stop` written `^C stop`. The blanks before a
 * right-hand part (`5 new ↓`) grow by what the text lost, so that part
 * stays at the right edge. */
function ctrlCStops(row: Row): Row {
  const at = row.spans.findIndex((part) => ESC_STOP.test(part.text));
  const found = row.spans[at];
  if (found === undefined) return row;
  const text = found.text.replace(ESC_STOP, `${STOP_KEY} `);
  const lost = found.text.length - text.length;
  const spans = row.spans.map((part, index) => {
    if (index === at) return { ...part, text };
    return index === at + 1 && part.text.trim() === "" ? { ...part, text: part.text + " ".repeat(lost) } : part;
  });
  return { ...row, spans };
}

/** While a card has the keys, Esc is the card's (it asks `reject?`) and
 * Esc Esc stops nothing, so the live line must not name it (UX review
 * 2026-12-30, finding rubric-21: one meaning for Esc per screen). Ctrl+C
 * still reaches the composer from under a card and stops the turn. */
function liveUnderCard(input: ScreenInput, live: Row[]): Row[] {
  return input.dock?.mode === "card" ? live.map(ctrlCStops) : live;
}

export function composeScreen(input: ScreenInput): Screen {
  const screen = emptyScreen();
  let whole: Row[] | undefined;
  const allThread = (): Row[] => (whole ??= wholeThread(input));
  for (const row of renderLines(input.view, width(input), threadUi(input))) screen[row.region].push(row);
  if (input.dock) withDock(input, input.dock, screen, allThread());
  if (input.nav.scroll > 0) scrollUp(input, screen, allThread());
  screen.live = liveUnderCard(input, screen.live);
  // A toast too long for the footer row: whole, above it; then a card's
  // keys when the footer row cannot name them.
  const above = aboveFooter(input, baseUi(input));
  screen.footer = [...above.toast, ...above.keys, ...screen.footer];
  screen.thread = welcomeThread(input, screen.thread);
  if (input.objects) {
    // The full semantic rows, not just their visible tail: an expanded body
    // may scroll its focused head offscreen without losing the selection.
    screen[OBJECT_THREAD_ROWS] = allThread();
    screen[OBJECT_SELECTION] = updateObjectSelection(scopedObjects(input), {
      screen: { thread: screen[OBJECT_THREAD_ROWS] },
      view: input.view,
      taskId: input.taskId,
      detail: input.nav.detail,
    });
  }
  return screen;
}

/** The regions top to bottom: the order they are drawn in. */
export const REGION_ORDER: readonly Region[] = ["header", "thread", "live", "dock", "composer", "footer"];

/** The frame as one list of rows. */
export function screenRows(screen: Screen): Row[] {
  return REGION_ORDER.flatMap((region) => screen[region]);
}
