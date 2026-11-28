/**
 * The left sidebar (plan section 5): New chat, a filter, the sessions
 * grouped Needs you / Working / Recent with counts and the pending
 * question. On a narrow screen it is a drawer: `open` says whether it is
 * shown (CSS hides it otherwise; the DOM is the same). Task ux-w2-04 (with
 * lib/sidebar.ts).
 *
 * DOM, exactly (class names are the test's selectors):
 *
 *   <aside class="r4-app-sidebar" data-open={open ? "true" : "false"} aria-label="Sessions">
 *     <div class="r4-app-sidebar-head">
 *       <button type="button" class="r4-app-new" onClick={onNew}>New chat</button>
 *       <input type="search" class="r4-app-filter" aria-label="Filter sessions"
 *              placeholder="Filter" value={filter}
 *              onChange={e => onFilter(e.target.value)} />
 *     </div>
 *     <p class="r4-app-sidebar-error" role="status">{error}</p>   only when `error` is set
 *     for each group of `groups`:
 *       <section class="r4-session-group" data-group={group.id}>
 *         <h3>{group.title}</h3>
 *         <ul>
 *           <li><button type="button" class="r4-session[ r4-current]" data-sid={row.sid}
 *                aria-current={row.current ? "page" : undefined}
 *                onClick={() => onOpen(row.sid)}>
 *             <span class="r4-session-title">{row.title}</span>
 *             <span class="r4-session-counts">{row.counts}</span>       only when counts is not ""
 *             <span class="r4-session-question">{row.question}</span>   only with a question
 *           </button></li>
 *         </ul>
 *       </section>
 *     no groups: <p class="r4-app-empty">{filter.trim() === "" ? "No sessions yet" : "No match"}</p>
 *   </aside>
 *
 * Escape pressed inside the aside (keydown on the aside) while `open`
 * calls `onClose()` and prevents the default; any other key is left alone.
 */

import type { KeyboardEvent, ReactElement } from "react";

import type { SessionGroup, SessionRow } from "../ui";

export interface SidebarProps {
  /** `sidebarGroups(...)` (lib/sidebar.ts). */
  groups: readonly SessionGroup[];
  filter: string;
  onFilter: (filter: string) => void;
  onOpen: (sid: string) => void;
  onNew: () => void;
  /** The drawer is shown (narrow screens). */
  open: boolean;
  onClose: () => void;
  /** The session list could not be read. */
  error?: string;
}

interface ItemProps {
  row: SessionRow;
  onOpen: (sid: string) => void;
}

function Item({ row, onOpen }: ItemProps): ReactElement {
  return (
    <li>
      <button
        type="button"
        className={row.current ? "r4-session r4-current" : "r4-session"}
        data-sid={row.sid}
        aria-current={row.current ? "page" : undefined}
        onClick={() => onOpen(row.sid)}
      >
        <span className="r4-session-title">{row.title}</span>
        {row.counts !== "" ? <span className="r4-session-counts">{row.counts}</span> : null}
        {row.question !== undefined ? <span className="r4-session-question">{row.question}</span> : null}
      </button>
    </li>
  );
}

function ErrorLine({ error }: { error?: string }): ReactElement | null {
  return error ? <p className="r4-app-sidebar-error" role="status">{error}</p> : null;
}

function EmptyNote({ groups, filter }: { groups: readonly SessionGroup[]; filter: string }): ReactElement | null {
  if (groups.length > 0) return null;
  return <p className="r4-app-empty">{filter.trim() === "" ? "No sessions yet" : "No match"}</p>;
}

export function Sidebar(props: SidebarProps): ReactElement {
  function onKeyDown(event: KeyboardEvent<HTMLElement>): void {
    if (event.key !== "Escape" || !props.open) return;
    event.preventDefault();
    props.onClose();
  }

  return (
    <aside className="r4-app-sidebar" data-open={props.open ? "true" : "false"} aria-label="Sessions" onKeyDown={onKeyDown}>
      <div className="r4-app-sidebar-head">
        <button type="button" className="r4-app-new" onClick={props.onNew}>New chat</button>
        <input
          type="search"
          className="r4-app-filter"
          aria-label="Filter sessions"
          placeholder="Filter"
          value={props.filter}
          onChange={(event) => props.onFilter(event.target.value)}
        />
      </div>
      <ErrorLine error={props.error} />
      {props.groups.map((group) => (
        <section key={group.id} className="r4-session-group" data-group={group.id}>
          <h3>{group.title}</h3>
          <ul>
            {group.rows.map((row) => <Item key={row.sid} row={row} onOpen={props.onOpen} />)}
          </ul>
        </section>
      ))}
      <EmptyNote groups={props.groups} filter={props.filter} />
    </aside>
  );
}
