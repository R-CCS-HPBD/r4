/**
 * One Thread (plan section 5): the breadcrumb of a Task, the notice, the
 * rows, the sticky live line with its Stop button, and the Ask card. The
 * composer is not here (the app mounts it under the session's Thread
 * only). Task ux-w2-05 (with lib/thread.ts).
 *
 * DOM, exactly (class names are the test's selectors):
 *
 *   <section class="r4-app-thread" aria-label={label} aria-busy={parts.loading ? "true" : undefined}>
 *     <nav class="r4-app-crumbs" aria-label="Breadcrumb">            only when parts.crumbs is not []
 *       <ol>
 *         <li><button type="button" class="r4-app-crumb"
 *                     onClick={() => onNavigate(crumb.route)}>{crumb.label}</button></li>   every crumb but the last
 *         <li><span class="r4-app-crumb" aria-current="page">{last.label}</span></li>       the last crumb
 *       </ol>
 *     </nav>
 *     <p class="r4-app-notice" role="status">{parts.notice}</p>       only when parts.notice is set
 *     <p class="r4-app-loading">Loading…</p>                          only when parts.loading
 *     <RowsView rows={parts.thread} focusId={focusId} onActivate={onActivate} label={label} />
 *                                                                     (console-ui; not while loading)
 *     <div class="r4-app-live" aria-live="polite">                    always rendered (an empty
 *                                                                     live region must exist before
 *                                                                     text arrives for screen readers)
 *       <RowsView rows={parts.live} label="Live" />                   only when parts.live is not []
 *       <button type="button" class="r4-app-stop" onClick={onStop}>Stop</button>
 *                                                                     only when parts.running
 *     </div>
 *     <AskCard sid={sid} ask={parts.ask} send={send} origin={origin} />   only when parts.ask is set
 *   </section>
 *
 * `origin`: when `parts.ask.taskId` is set and differs from `taskId` (a
 * child's Ask shown in the parent's Thread), the title of that Task in
 * `taskTitles` (or the task id when absent); otherwise undefined.
 */

import type { ReactElement } from "react";

import { AskCard, RowsView } from "../ui";
import type { Ask, Command } from "../ui";
import type { Crumb, Route, ThreadParts } from "../types";

export interface ThreadPaneProps {
  sid: string;
  /** The Task this pane shows; undefined for the session's Thread. */
  taskId?: string;
  /** `threadParts(...)` (lib/thread.ts). */
  parts: ThreadParts;
  /** The section's accessible name, e.g. `Conversation` or `Task thread`. */
  label: string;
  /** Task id → title, for the Ask card's origin. */
  taskTitles?: Readonly<Record<string, string>>;
  focusId?: string;
  /** A click or Enter on an expandable row (RowsView `onActivate`). */
  onActivate?: (id: string) => void;
  onNavigate: (route: Route) => void;
  onStop: () => void;
  send: (command: Command) => void;
}

function Breadcrumbs(props: { crumbs: readonly Crumb[]; onNavigate: (route: Route) => void }): ReactElement | null {
  if (props.crumbs.length === 0) return null;
  return (
    <nav className="r4-app-crumbs" aria-label="Breadcrumb">
      <ol>
        {props.crumbs.map((crumb, index) => (
          <li key={`${crumb.label}:${index}`}>
            {index === props.crumbs.length - 1 ? (
              <span className="r4-app-crumb" aria-current="page">
                {crumb.label}
              </span>
            ) : (
              <button type="button" className="r4-app-crumb" onClick={() => props.onNavigate(crumb.route)}>
                {crumb.label}
              </button>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

function Notice(props: { notice?: string }): ReactElement | null {
  if (props.notice === undefined) return null;
  return (
    <p className="r4-app-notice" role="status">
      {props.notice}
    </p>
  );
}

function ThreadRows(props: {
  loading: boolean;
  rows: ThreadParts["thread"];
  label: string;
  focusId?: string;
  onActivate?: (id: string) => void;
}): ReactElement {
  if (props.loading) return <p className="r4-app-loading">Loading…</p>;
  return <RowsView rows={props.rows} focusId={props.focusId} onActivate={props.onActivate} label={props.label} />;
}

function LiveRegion(props: { live: ThreadParts["live"]; running: boolean; onStop: () => void }): ReactElement {
  return (
    <div className="r4-app-live" aria-live="polite">
      {props.live.length === 0 ? null : <RowsView rows={props.live} label="Live" />}
      {props.running ? (
        <button type="button" className="r4-app-stop" onClick={props.onStop}>
          Stop
        </button>
      ) : null}
    </div>
  );
}

function originFor(ask: Ask, taskId: string | undefined, titles: Readonly<Record<string, string>> | undefined): string | undefined {
  const originId = ask.taskId;
  if (originId === undefined || originId === taskId) return undefined;
  if (titles !== undefined && Object.hasOwn(titles, originId)) return titles[originId];
  return originId;
}

function AskRegion(props: {
  sid: string;
  ask: Ask | undefined;
  taskId?: string;
  taskTitles?: Readonly<Record<string, string>>;
  send: (command: Command) => void;
}): ReactElement | null {
  if (props.ask === undefined) return null;
  return (
    <AskCard
      sid={props.sid}
      ask={props.ask}
      send={props.send}
      origin={originFor(props.ask, props.taskId, props.taskTitles)}
    />
  );
}

export function ThreadPane(props: ThreadPaneProps): ReactElement {
  const { parts } = props;
  return (
    <section className="r4-app-thread" aria-label={props.label} aria-busy={parts.loading ? "true" : undefined}>
      <Breadcrumbs crumbs={parts.crumbs} onNavigate={props.onNavigate} />
      <Notice notice={parts.notice} />
      <ThreadRows
        loading={parts.loading}
        rows={parts.thread}
        focusId={props.focusId}
        onActivate={props.onActivate}
        label={props.label}
      />
      <LiveRegion live={parts.live} running={parts.running} onStop={props.onStop} />
      <AskRegion sid={props.sid} ask={parts.ask} taskId={props.taskId} taskTitles={props.taskTitles} send={props.send} />
    </section>
  );
}
