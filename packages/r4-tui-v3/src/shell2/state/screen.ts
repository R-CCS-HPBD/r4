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
  renderLines,
  threadRows,
} from "../../../../r4-console-core/src/render/index";
import { attention, sessionAttention } from "../../../../r4-console-core/src/tasks/index";
import { type SessionView, type ViewState, turnsOf } from "../../../../r4-console-core/src/view/index";
import { type DockFace, dockCap, dockFaceRows, dockFooterKeys, placeDock } from "../dock";
import { KEY, helpKey } from "../keys-vocab";
import { type ObjectControllerState, type ObjectSelection, initialObjectState, updateObjectSelection } from "../objects";
import { type StatuslineContext, refreshStatusline } from "../../lib/statusline";
import { activeAccount } from "./account";
import { SHELL_VERSION } from "../brand";
import { activeGlyphOptions } from "../settings/active";
import { type NavState, toastAt } from "./nav";

export interface ScreenInput {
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

/** The footer exception of a console started with no bridge
 * (`state/runtime.ts`: `offline: no bridge`). */
function isOffline(input: ScreenInput): boolean {
  return input.exceptions.some((text) => text.startsWith("offline"));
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

/** After a failed turn the core names `. retry · edit · details`. Lane
 * UX-S4 has the verb menu of a Task (`menu/`, `turnVerbs` for a turn), but
 * `.` on the composer types a dot and the Thread has no focus of its own
 * yet, so the footer still names the key that exists. */
function footerKeys(view: SessionView): { keys?: readonly string[] } {
  return turnsOf(view).at(-1)?.status === "failed" ? { keys: [KEY.details] } : {};
}

/** The footer keys of what has the keys: the Tasks list or its menu
 * (`keys`), else the dock's card, else the view's. */
function focusKeys(input: ScreenInput): { keys?: readonly string[] } {
  const keys = input.keys ?? (input.dock ? dockFooterKeys(input.dock) : undefined);
  return keys ? { keys } : footerKeys(input.view);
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

/** The UI state `renderLines` takes, from the shell's own state. */
export function threadUi(input: ScreenInput): ThreadUi {
  const toast = toastAt(input.nav, input.now);
  const counts = input.state === undefined ? sessionAttention(input.view) : attention(input.state);
  const objects = input.objects === undefined ? undefined : scopedObjects(input);
  return {
    // Lane UX-S7: the ASCII set and the static running mark, when set.
    ...activeGlyphOptions(),
    now: input.now,
    attention: counts,
    height: coreHeight(input),
    spinnerFrame: input.spinnerFrame,
    detail: input.nav.detail,
    ...(objects === undefined ? {} : { focus: objects.focusId, expand: objects.expand }),
    input: "",
    queued: input.queued,
    exceptions: input.exceptions,
    ...focusKeys(input),
    ...helpUi(input),
    ...(input.tzOffsetMin === undefined ? {} : { tzOffsetMin: input.tzOffsetMin }),
    ...(input.taskId === undefined ? {} : { taskId: input.taskId }),
    ...(input.answering === undefined ? {} : { answering: input.answering }),
    ...(input.liveTokens === undefined ? {} : { liveTokens: input.liveTokens }),
    ...(toast === "" && input.nav.notice === "" ? {} : { toast: toast || input.nav.notice }),
    ...(input.recent === undefined ? {} : { recent: input.recent }),
    ...brandUi(input),
  };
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
 * dock cap allows, and the Thread cut to what is left of the same frame. */
function withDock(input: ScreenInput, face: DockFace, screen: Screen, thread: Row[]): void {
  const ui = threadUi(input);
  const fixed = screen.header.length + screen.live.length + screen.composer.length + screen.footer.length;
  const rows = dockFaceRows(face, makeCtx(input.view, width(input), ui), dockCap(ui.height ?? MIN_HEIGHT, fixed));
  const placed = placeDock({ thread: screen.thread, dock: screen.dock }, thread, rows, ui.focus);
  screen.thread = placed.thread;
  screen.dock = placed.dock;
}

export function composeScreen(input: ScreenInput): Screen {
  const screen = emptyScreen();
  let whole: Row[] | undefined;
  const allThread = (): Row[] => (whole ??= wholeThread(input));
  for (const row of renderLines(input.view, width(input), threadUi(input))) screen[row.region].push(row);
  if (input.dock) withDock(input, input.dock, screen, allThread());
  if (input.nav.scroll > 0) {
    const all = allThread();
    const below = Math.min(Math.max(0, input.nav.scroll), Math.max(0, all.length - screen.thread.length));
    if (below > 0 && screen.live.length > 0) {
      screen.live = liveLine(makeCtx(input.view, width(input), { ...threadUi(input), newBelow: below }));
    }
    const window = scrolled(input, screen.thread.length, all);
    if (window.length === screen.thread.length) screen.thread = window;
  }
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
