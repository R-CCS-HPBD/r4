/**
 * The session list of the sidebar (plan section 5) and of the Sessions page
 * (Ctrl+K). Task w1-05.
 *
 * The component keeps its own cursor: an index (start −1) and the sid of
 * the row it was put on.
 *
 * DOM, from `sessionGroups(state, { currentSid, filter })`:
 *
 *   <nav class="r4-sessions" aria-label="Conversations" tabIndex={0} onKeyDown>
 *     <section class="r4-session-group" data-group={group.id}>
 *       <h3>{group.title}</h3>
 *       <ul>
 *         <li>
 *           <button type="button" data-sid={row.sid}
 *                   class="r4-session[ r4-current][ r4-focused]"
 *                   aria-current={row.current ? "page" : undefined}>
 *             <span class="r4-session-title">{row.title}</span>
 *             <span class="r4-session-counts">{row.counts}</span>     only when counts is not ""
 *             <span class="r4-session-question">{row.question}</span> only with a question
 *           </button>
 *         </li>
 *       </ul>
 *     </section>
 *   </nav>
 *
 * `r4-focused` is on the row at the cursor (index into `flatRows(groups)`).
 * The cursor follows the session it was put on when the rows reorder (a
 * session with new activity moves up); when that session is gone it keeps
 * its index, clamped to the last row, so the marked row is always the one
 * Enter opens.
 *
 * - A click on a row: `onOpen(sid)`.
 * - keydown on the nav: `sessionKey(cursor, flatRows(groups), keyOf(event))`;
 *   when used, `event.preventDefault()`; the cursor is kept; `open` →
 *   `onOpen(open)`. Enter or Space on a row button is left to that button
 *   (its click opens ITS session).
 * - No groups: the nav holds one `<p>` with the text `No conversations yet`.
 */

import { type KeyboardEvent, type ReactElement, useState } from "react";

import type { ViewState } from "../core";
import { flatRows, sessionGroups, sessionKey } from "../model/sessions";
import { type SessionRow, isButtonActivation, keyOf } from "../types";

function rowClass(current: boolean, focused: boolean): string {
  return ["r4-session", current ? "r4-current" : "", focused ? "r4-focused" : ""].filter(Boolean).join(" ");
}

export interface SessionListProps {
  state: ViewState;
  currentSid?: string;
  filter?: string;
  onOpen: (sid: string) => void;
}

/** The cursor and the sid of the row it was put on. */
interface Cursor {
  index: number;
  sid?: string;
}

/** The row index the cursor stands on now: its session's row when that is
 * still listed (rows reorder as sessions get activity), else the index
 * clamped to the last row. */
function cursorIndex(cursor: Cursor, rows: readonly SessionRow[]): number {
  const at = cursor.sid === undefined ? -1 : rows.findIndex((row) => row.sid === cursor.sid);
  return at >= 0 ? at : Math.min(cursor.index, rows.length - 1);
}

export function SessionList(props: SessionListProps): ReactElement {
  const [cursor, setCursor] = useState<Cursor>({ index: -1 });
  const groups = sessionGroups(props.state, { currentSid: props.currentSid, filter: props.filter });
  const rows = flatRows(groups);
  const focusedSid = rows[cursorIndex(cursor, rows)]?.sid;

  function onKeyDown(event: KeyboardEvent<HTMLElement>): void {
    if (isButtonActivation(event)) return;
    const result = sessionKey(cursorIndex(cursor, rows), rows, keyOf(event));
    if (!result.used) return;
    event.preventDefault();
    setCursor({ index: result.cursor, sid: rows[result.cursor]?.sid });
    if (result.open !== undefined) props.onOpen(result.open);
  }

  return (
    <nav className="r4-sessions" aria-label="Conversations" tabIndex={0} onKeyDown={onKeyDown}>
      {groups.length === 0 ? <p>No conversations yet</p> : null}
      {groups.map((group) => (
        <section key={group.id} className="r4-session-group" data-group={group.id}>
          <h3>{group.title}</h3>
          <ul>
            {group.rows.map((row) => (
              <li key={row.sid}>
                <button
                  type="button"
                  data-sid={row.sid}
                  className={rowClass(row.current, focusedSid === row.sid)}
                  aria-current={row.current ? "page" : undefined}
                  onClick={() => props.onOpen(row.sid)}
                >
                  <span className="r4-session-title">{row.title}</span>
                  {row.counts !== "" ? <span className="r4-session-counts">{row.counts}</span> : null}
                  {row.question !== undefined ? <span className="r4-session-question">{row.question}</span> : null}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </nav>
  );
}
