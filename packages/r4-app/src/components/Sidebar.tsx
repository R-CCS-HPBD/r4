/** Native Workspace navigation and R4 chat sessions. On narrow screens the
 * same aside is a drawer; every service button changes a real Route. */

import type { KeyboardEvent, ReactElement } from "react";

import type { Route } from "../types";
import type { SessionGroup, SessionRow } from "../ui";

export interface SidebarProps {
  groups: readonly SessionGroup[];
  filter: string;
  route: Route;
  onFilter: (filter: string) => void;
  onOpen: (sid: string) => void;
  onNavigate: (route: Route) => void;
  onNew: () => void;
  open: boolean;
  onClose: () => void;
  error?: string;
}

function Item({ row, onOpen }: { row: SessionRow; onOpen: (sid: string) => void }): ReactElement {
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

function ServiceButton({
  label,
  name,
  current,
  target,
  onNavigate,
}: {
  label: string;
  name: string;
  current: boolean;
  target: Route;
  onNavigate: (route: Route) => void;
}): ReactElement {
  return (
    <button
      type="button"
      className={current ? "r4-app-service r4-current" : "r4-app-service"}
      data-service={name}
      aria-current={current ? "page" : undefined}
      onClick={() => onNavigate(target)}
    >
      {label}
    </button>
  );
}

function Services({ route, onNavigate }: { route: Route; onNavigate: (route: Route) => void }): ReactElement {
  const chat = route.page === "home" || route.page === "session" || route.page === "task";
  const workflow = route.page === "workflows" || route.page === "workflow";
  return (
    <nav className="r4-app-services" aria-label="R4 services">
      <ServiceButton label="Conversations" name="chat" current={chat} target={{ page: "home" }} onNavigate={onNavigate} />
      <ServiceButton label="Model Services" name="models" current={route.page === "models"} target={{ page: "models" }} onNavigate={onNavigate} />
      <ServiceButton label="Workflows" name="workflows" current={workflow} target={{ page: "workflows" }} onNavigate={onNavigate} />
    </nav>
  );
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
    <aside className="r4-app-sidebar" data-open={props.open ? "true" : "false"} aria-label="Workspace" onKeyDown={onKeyDown}>
      <Services route={props.route} onNavigate={props.onNavigate} />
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
      {props.error ? <p className="r4-app-sidebar-error" role="status">{props.error}</p> : null}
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
