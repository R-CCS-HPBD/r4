/**
 * The seam of lane UX-S4 (UI overhaul plan 2026-11-24, sections 2.2, 2.6 and
 * 2.7): the Tasks side region (page, drawer, dock), the child Thread, Ctrl+G
 * and the restart rebuild. Types only; every module of `tasks/` and `menu/`
 * is pure and is written against this file.
 *
 * | Module | Exports |
 * |---|---|
 * | `row-key.ts` | `rowKey` |
 * | `placement.ts` | `sidePlacement` |
 * | `window.ts` | `windowStart`, `windowSlice`, `listLineCount`, `rowLine` |
 * | `folds.ts` | `effectiveFolded`, `applyFolds` |
 * | `list-state.ts` | `initialList`, `cursorIndex`, `listKey` |
 * | `panel.ts` | `panelLines`, `panelRows`, `filterRow` |
 * | `scope.ts` | `noteOrigins`, `applyScope`, `splitScope`, `scopeWords`, `scopeHint` (2026-12-25) |
 * | `thread-nav.ts` | `canEnter`, `enterTask`, `leaveTask`, `currentTaskId`, `reconcilePath`, `readOnlyLabel`, `gotoAsk` |
 * | `poll.ts` | `listRequests`, `detailRequests`, `foldReply`, `pollOps` |
 *
 * **Chords.** Every key reducer of this lane takes a key by the name the
 * composer gives it (`chordOf` in `../composer/keys.ts`): `enter`, `escape`,
 * `up`, `down`, `left`, `right`, `pageup`, `pagedown`, `home`, `end`,
 * `backspace`, `space`, `ctrl+u`, and a key that types one character is
 * that character (`a`, `A`, `.`, `1`, `?`).
 */

import type { ScopeNote } from "./scope";
import type { Row } from "../../../../r4-console-core/src/render/index";
import type { GlyphOptions, TaskRowRef, TaskSections } from "../../../../r4-console-core/src/tasks/index";

// ── placement (plan section 2.2, "Side region") ─────────────────────────────

/** The user's `tasks:` setting. */
export type TasksSetting = "auto" | "docked" | "off";

/** `none`: no side region. `page`: Tasks takes the Thread's rows (under 100
 * columns). `drawer`: a right column of `drawerCols(width)` (100 to 159
 * columns: 38 % of the width, at most 40). `dock`: a right column of 44
 * (160 columns and wider). Lane L4 2026-12-04: the drawer starts at 100, as
 * the classic pane does (plan P6); it started at 120. */
export type SideMode = "none" | "page" | "drawer" | "dock";

export interface Placement {
  mode: SideMode;
  /** Columns of the Tasks region: the whole width for a page,
   * `drawerCols(width)` for a drawer, 44 for a dock, 0 for none. */
  sideWidth: number;
  /** Columns left for the Thread: `width - sideWidth`; 0 for a page. */
  threadWidth: number;
}

export const PAGE_BELOW = 100;
export const DOCK_FROM = 160;
/** The widest drawer; a narrower terminal gets `DRAWER_SHARE` of its width. */
export const DRAWER_COLS = 40;
export const DRAWER_SHARE = 0.38;
export const DOCK_COLS = 44;

/** The drawer's columns at `width` (100 to 159): `min(40, floor(0.38 * width))`. */
export function drawerCols(width: number): number {
  return Math.min(DRAWER_COLS, Math.floor(DRAWER_SHARE * width));
}

// ── the list ────────────────────────────────────────────────────────────────

/** Row key → folded (true) or open (false): what the user set with Left and
 * Right. A key that is absent leaves the core's fold (60 s rule) alone. */
export type FoldOverrides = Readonly<Record<string, boolean>>;

/** The state of the Tasks list that is not in the view contract. */
export interface TasksListState {
  /** The key (`rowKey`) of the row that has the focus bar; null before the
   * first move. A key that is no longer in the list means the first row. */
  cursor: string | null;
  /** The filter as typed (not trimmed); at most `FILTER_MAX` characters. */
  filter: string;
  folds: FoldOverrides;
}

export const FILTER_MAX = 64;

/** What a key press in the list needs to know. */
export interface ListContext {
  /** The rows on display, in display order (`sectionRows` of the sections
   * after the filter and `applyFolds`). */
  rows: readonly TaskRowRef[];
  /** Rows PgUp and PgDn move; at least 1. */
  page: number;
}

export type ListEffect =
  /** Esc with an empty filter: close the page or drawer. */
  | { kind: "close" }
  /** Enter on a Task: show its Thread. `askId` when the row is an Ask of it. */
  | { kind: "enter"; sid: string; taskId: string; askId?: string }
  /** Enter on an Ask no Task owns: open its card in the dock. */
  | { kind: "focusAsk"; sid: string; askId: string }
  /** A digit on a row that waits for the user: answer with that option. */
  | { kind: "answer"; sid: string; askId: string; optionId: string }
  /** `.` on a Task: open its verb menu. */
  | { kind: "menu"; sid: string; taskId: string }
  | { kind: "toast"; text: string };

export interface ListResult {
  list: TasksListState;
  effect?: ListEffect;
}

// ── the panel ───────────────────────────────────────────────────────────────

export interface PanelInput extends GlyphOptions {
  /** The sections on display (after the filter and `applyFolds`). */
  sections: TaskSections;
  /** Index into `sectionRows(sections)` of the focused row; -1 for none
   * (the keyboard is elsewhere). */
  cursor: number;
  /** The list has the keys. A list with rows marks the focused row; an
   * empty one marks its one line (UX review 2026-12-30, rubric-28: nothing
   * on screen said where the keys were). Absent: it has not. */
  focused?: boolean;
  filter: string;
  mode: Exclude<SideMode, "none">;
  /** Columns of the region, the drawer's border included. */
  width: number;
  /** Rows of the region. `panelRows` returns exactly this many. */
  height: number;
  /** The first list line shown (`windowStart`). */
  start: number;
  /** Epoch milliseconds. */
  now: number;
  /** Minutes east of UTC for `sleeping until hh:mm`. */
  utcOffsetMin?: number;
  /** The focused row's detail (`detail.ts`, 2026-12-24): the region's last
   * rows, under one blank row. Absent or empty: the list has every row. */
  detail?: readonly { text: string; dim: boolean }[];
  /** The project scope to name (`scope.ts`, 2026-12-25); absent: the
   * session has no project, and nothing is left out. */
  scope?: ScopeNote;
}

/** One line of the list before it is windowed. */
export interface PanelLine {
  text: string;
  /** `title`: a section header. `needs`, `running`, `done`: a row of that
   * section. `empty`: the one line of a list with no row. */
  kind: "title" | "needs" | "running" | "done" | "empty";
  /** Index into `sectionRows`; -1 for a title and for `empty`. */
  row: number;
}

export type PanelRows = Row[];

// ── the child Thread and Ctrl+G ─────────────────────────────────────────────

/** The Tasks the Thread on screen is inside, outermost first. Empty: the
 * session's own Thread. The last id is the Task whose turns are shown. */
export interface ThreadPath {
  taskIds: readonly string[];
}

export interface EnterResult {
  path: ThreadPath;
  /** Why the path did not change. */
  toast?: string;
}

/** What Ctrl+G does. `here`: the Ask is in the session on screen; open its
 * card (`ThreadUi.answering`). `elsewhere`: it is in another session; the
 * toast names it (switching sessions is lane UX-S5). */
export type GotoAsk =
  | { kind: "none"; toast: string }
  | { kind: "here"; sid: string; askId: string; path: readonly string[] }
  | { kind: "elsewhere"; sid: string; askId: string; path: readonly string[]; toast: string };

// ── the restart rebuild ─────────────────────────────────────────────────────

/** One bridge RPC of the task poll. */
export interface PollRequest {
  method: string;
  params: Readonly<Record<string, string>>;
  timeoutMs: number;
}

export const POLL_TIMEOUT_MS = 15_000;
/** At most this many detail requests per kind in one poll. */
export const POLL_DETAIL_MAX = 8;
