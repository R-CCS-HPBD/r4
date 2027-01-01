/**
 * The session list (plan section 2.2 "Sessions" and section 5: the sidebar
 * grouped Needs you / Working / Recent, each row with its task counts and,
 * when blocked, the pending question). Pure; every count and label comes
 * from the core. Task w1-05.
 */

import { attentionLabel, lastActivity, openAsks, sessionViews, viewAttention } from "../core";
import type { ViewState } from "../core";
import type { KeyPress, SessionGroup, SessionGroupId, SessionKeyResult, SessionListOptions, SessionRow } from "../types";
import { SESSION_GROUP_TITLES, isChord } from "../types";

/** What a conversation without a title is called, wherever it is named
 * (UX review 2026-12-30, web-next-persona-14: one name per thing). */
export const NO_TITLE = "New conversation";

const GROUP_ORDER: readonly SessionGroupId[] = ["needs", "working", "recent"];

function groupOf(counts: { running: number; needsYou: number }, state: string): SessionGroupId {
  if (counts.needsYou > 0 || state === "needs_you") return "needs";
  if (counts.running > 0 || state === "working") return "working";
  return "recent";
}

function matches(row: SessionRow, filter: string): boolean {
  const text = filter.trim().toLowerCase();
  if (text === "") return true;
  return [row.title, row.project, row.question ?? ""].some((field) => field.toLowerCase().includes(text));
}

function byNewest(a: SessionRow, b: SessionRow): number {
  if (a.lastAt !== b.lastAt) return b.lastAt - a.lastAt;
  return a.sid < b.sid ? -1 : a.sid > b.sid ? 1 : 0;
}

/**
 * One row per session of `state`, in the state's session order (no
 * grouping, no filter).
 *
 * - `title`: `session.title`, or `New conversation` when it is "" (after trim).
 * - `project`: `session.project`.
 * - `running`, `needsYou`: the core's task-tree counts for the session
 *   (`viewAttention(view)` from `../core`).
 * - `counts`: `attentionLabel({ running, needsYou }, "")`.
 * - `question`: the `prompt` of the session's oldest open Ask (the core's
 *   `openAsks(view)[0]`); no key when there is none.
 * - `lastAt`: the core's `lastActivity(view)`.
 * - `group`: `needs` when `needsYou` > 0 or `session.state` is
 *   `needs_you`; else `working` when `running` > 0 or `session.state` is
 *   `working`; else `recent`.
 * - `current`: `sid === options.currentSid`.
 */
export function sessionRows(state: ViewState, options?: SessionListOptions): SessionRow[] {
  return sessionViews(state).map((view) => {
    const counts = viewAttention(view);
    const question = openAsks(view)[0]?.prompt;
    const row: SessionRow = {
      sid: view.session.id,
      title: view.session.title.trim() === "" ? NO_TITLE : view.session.title,
      project: view.session.project,
      group: groupOf(counts, view.session.state),
      running: counts.running,
      needsYou: counts.needsYou,
      counts: attentionLabel(counts, ""),
      lastAt: lastActivity(view),
      current: view.session.id === options?.currentSid,
    };
    return question === undefined ? row : { ...row, question };
  });
}

/**
 * The rows of `sessionRows(state, options)` in groups, in the order
 * needs, working, recent; a group with no row is left out. `title` is
 * SESSION_GROUP_TITLES[id].
 *
 * - `options.filter` (trimmed, case-insensitive) not "": a row stays when
 *   its title, project or question contains the text.
 * - Order inside a group: `lastAt` descending (newest first), ties by
 *   `sid` ascending.
 */
export function sessionGroups(state: ViewState, options?: SessionListOptions): SessionGroup[] {
  const rows = sessionRows(state, options).filter((row) => matches(row, options?.filter ?? ""));
  return GROUP_ORDER.flatMap((id) => {
    const group = rows.filter((row) => row.group === id).sort(byNewest);
    return group.length === 0 ? [] : [{ id, title: SESSION_GROUP_TITLES[id], rows: group }];
  });
}

/** The rows of `groups` in display order: what `cursor` indexes. */
export function flatRows(groups: readonly SessionGroup[]): SessionRow[] {
  return groups.flatMap((group) => group.rows);
}

/** The cursor after a navigation key; -1 when the key is not one. */
function moved(cursor: number, last: number, key: string): number {
  switch (key) {
    case "ArrowDown":
      return Math.min(cursor + 1, last);
    case "ArrowUp":
      return Math.max(cursor - 1, 0);
    case "Home":
      return 0;
    case "End":
      return last;
    default:
      return -1;
  }
}

/**
 * One key in the list. `rows` is `flatRows(groups)`; `cursor` −1 means no
 * row has the cursor.
 *
 * - `isChord(press)`: `{ cursor, used: false }`.
 * - No rows: `ArrowUp`, `ArrowDown`, `Home`, `End`, `Enter` give
 *   `{ cursor: -1, used: true }`.
 * - `ArrowDown`: min(cursor + 1, last); from −1 it goes to 0.
 * - `ArrowUp`: max(cursor − 1, 0); from −1 it goes to 0.
 * - `Home`: 0. `End`: last.
 * - `Enter`: when `rows[cursor]` exists, `open` is its sid; `used: true`
 *   either way.
 * - anything else: `{ cursor, used: false }`.
 * A cursor past the last row is first clamped to the last row.
 */
export function sessionKey(cursor: number, rows: readonly SessionRow[], press: KeyPress): SessionKeyResult {
  if (isChord(press)) return { cursor, used: false };
  const last = rows.length - 1;
  if (last < 0) {
    const used = ["ArrowUp", "ArrowDown", "Home", "End", "Enter"].includes(press.key);
    return used ? { cursor: -1, used: true } : { cursor, used: false };
  }
  const at = Math.min(cursor, last);
  const next = moved(at, last, press.key);
  if (next >= 0) return { cursor: next, used: true };
  if (press.key !== "Enter") return { cursor: at, used: false };
  const row = rows[at];
  return row === undefined ? { cursor: at, used: true } : { cursor: at, used: true, open: row.sid };
}
