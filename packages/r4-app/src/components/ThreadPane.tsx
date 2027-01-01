/**
 * One Thread (plan section 5): the breadcrumb of a Task, the notice, the
 * rows, the sticky live line with its Stop button, and the Ask card. The
 * composer is not here (the app mounts it under the session's Thread
 * only). Task ux-w2-05 (with lib/thread.ts).
 *
 * DOM, exactly (class names are the test's selectors):
 *
 *   <section class="r4-app-thread" aria-label={label} aria-busy={parts.loading ? "true" : undefined}
 *            tabIndex={-1} (only while parts.phase is not "ready") onScroll>
 *    <div class="r4-app-thread-head">                                only when there is a breadcrumb or a
 *                                                                     run line; it stays at the top of
 *                                                                     the scroller (app.css), so the way
 *                                                                     back is never scrolled away. The
 *                                                                     section's `scroll-padding-top` is
 *                                                                     the head's height (inline style;
 *                                                                     none without a head), so a row
 *                                                                     that gets the focus or is scrolled
 *                                                                     into view is not left under it
 *     <nav class="r4-app-crumbs" aria-label="Breadcrumb">            only when parts.crumbs is not []
 *       <ol>
 *         <li><button type="button" class="r4-app-crumb"
 *                     onClick={() => onNavigate(crumb.route)}>{crumb.label}</button></li>   every crumb but the last
 *         <li><span class="r4-app-crumb" aria-current="page">{last.label}</span></li>       the last crumb
 *       </ol>
 *     </nav>
 *     <p class="r4-app-run">                                          only when parts.run is set
 *       <span class="r4-app-run-id">Run {parts.run.id}</span>
 *       <button type="button" class="r4-app-run-open"
 *               onClick={() => onNavigate(parts.run.route)}>Open run and outputs</button>
 *     </p>
 *    </div>
 *     <p class="r4-app-notice" role="status">{parts.notice}</p>       only when parts.notice is set
 *     <p class="r4-app-loading" role="status">Loading conversation…</p>   only when parts.phase is "loading"
 *     <div class="r4-app-state" data-phase={parts.phase} role="alert">   only when parts.phase is "retrying",
 *                                                                     "failed" or "missing" (types.ts
 *                                                                     PHASE_TEXT: unreachable, refused and
 *                                                                     not found are three displays)
 *       <p>{PHASE_TEXT[parts.phase]}</p>
 *       <button type="button" class="r4-app-state-retry" onClick={onReload}>Retry now</button>
 *                                                                     "retrying" and "failed", when
 *                                                                     onReload is given
 *       <button type="button" class="r4-app-state-back"
 *               onClick={() => onNavigate({ page: "home" })}>Back to conversations</button>
 *                                                                     "failed" and "missing"
 *     </div>
 *     <p class="r4-app-empty">Nothing recorded for this step yet.</p> only for a Task (taskId set) that
 *                                                                     is not loading and has no thread
 *                                                                     row, no live row and no Ask card
 *     <RowsView rows={parts.thread} focusId={focusId} onActivate={onActivate}
 *               canActivate={canActivate} label={label} />            (console-ui; only when parts.phase
 *                                                                     is "ready")
 *     <div class="r4-app-turn-retry">                                 only when parts.retry is set and
 *                                                                     onRetryTurn is given: the last turn
 *                                                                     failed at the model (web-next-rubric-25:
 *                                                                     the advice names controls that exist)
 *       <button type="button" class="r4-app-turn-retry-send"
 *               aria-disabled={retryPending ? "true" : undefined}
 *               onClick={() => onRetryTurn(parts.retry)}>Send the message again</button>
 *                                                                     (the mount sends one message however
 *                                                                     often it is clicked. The button is
 *                                                                     not `disabled` and keeps its words
 *                                                                     and so its size: the second click
 *                                                                     of a double click still lands on it
 *                                                                     and does not drop the focus on the
 *                                                                     page)
 *       <button type="button" class="r4-app-turn-retry-models"
 *               onClick={() => onNavigate({ page: "models" })}>Model Services</button>
 *       <span class="r4-app-turn-retry-status" role="status">Sending…</span>   while retryPending
 *     </div>
 *     <div class="r4-app-live" aria-live="polite">                    always rendered (an empty
 *                                                                     live region must exist before
 *                                                                     text arrives for screen readers)
 *       <RowsView rows={parts.live} label="Live" />                   only when parts.live is not []
 *       <button type="button" class="r4-app-stop" onClick={onStop}>Stop</button>
 *                                                                     only when parts.running and onStop
 *                                                                     is given (a Stop the server cannot
 *                                                                     serve is not offered)
 *     </div>
 *     <p class="r4-app-ask-status" role="status">                     always rendered (see above); not
 *                                                                     drawn, read by a screen reader
 *       {askCardLabel(ask)}. {the card's keys line}                   only when parts.ask is set
 *     </p>
 *     <AskCard sid={sid} ask={parts.ask} send={send} origin={origin}
 *              autoFocus={() => !typing()} />                         only when parts.ask is set
 *     <p class="r4-app-ask-away">{ASK_AWAY_TEXT}</p>                  only when parts.ask is set and the
 *                                                                     focus is in a text field outside
 *                                                                     the card (the message box)
 *   </section>
 *
 * The Ask card takes the keyboard focus when it appears, unless the user
 * is typing (lib/typing.ts: a key pressed in a text field in the last
 * TYPING_MS, or the focus in a text field that holds text); then it is
 * only announced by the status line, and the keys go on into what they
 * were typing; a line under the card then says how to answer it (the
 * card's keys line names keys that work only once the card has the
 * focus). A key on a button or a row (Enter on the conversation's row in
 * the sidebar) is not typing.
 * When the card goes away (answered, refused, dismissed) and the focus
 * would be left on the page, it goes back to what had it before the card
 * took it, else to the message box (lib/ask-focus.ts): what the user
 * types next is not lost (decision D3).
 *
 * `origin`: when `parts.ask.taskId` is set and differs from `taskId` (a
 * child's Ask shown in the parent's Thread), the title of that Task in
 * `taskTitles` (or the task id when absent); otherwise undefined.
 *
 * Following (lib/follow.ts): the section is the scroller. After a render
 * in which `tailKey(parts)` changed (a new row at the end, more text in
 * the last row, the live line, the Ask card) the section is scrolled to
 * its end, unless the reader had scrolled away from the end (`atEnd` at
 * their last scroll event was false). A new `sid` or `taskId`, and a new
 * value of `followEpoch` (the mount changes it when the user sends a
 * message: they want to see it and its answer), follow again at once.
 *
 * Focus (`useReloadFocus`): "Retry now" goes away when the stream opens
 * again; the focus it had is then put on the section, and once the Thread
 * is on screen `onLoaded` is called so that the mount gives it to the
 * control the user needs next. It is never left on the page itself.
 */

import { type ReactElement, type RefObject, type UIEvent, useEffect, useLayoutEffect, useRef } from "react";

import { AskCard, RowsView, askCardFor, askCardKeys, askCardLabel } from "../ui";
import type { Ask, Command } from "../ui";
import { ASK_AWAY_TEXT, useAskFocusReturn, useTextFocus } from "../lib/ask-focus";
import { atEnd, tailKey } from "../lib/follow";
import { useTyping } from "../lib/typing";
import { type Crumb, EMPTY_TASK_THREAD, PHASE_TEXT, type Route, type RunLink, type ThreadParts, type TurnRetry } from "../types";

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
  /** Does activating the row with this id do something (RowsView)? */
  canActivate?: (id: string) => boolean;
  /** A new value makes the Thread follow its end again (a message sent). */
  followEpoch?: number;
  onNavigate: (route: Route) => void;
  /** Absent: no Stop button (the server cannot stop this Thread's run). */
  onStop?: () => void;
  send: (command: Command) => void;
  /** Open the session's stream again (a Thread that could not load). */
  onReload?: () => void;
  /** The Thread came on screen after a "Retry now" and the focus is still
   * where that button left it: the mount moves it on. */
  onLoaded?: () => void;
  /** Send the failed turn's message again (`parts.retry`). */
  onRetryTurn?: (retry: TurnRetry) => void;
  /** That message is on its way: the mount does not send it a second time. */
  retryPending?: boolean;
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

function RunLine(props: { run?: RunLink; onNavigate: (route: Route) => void }): ReactElement | null {
  const run = props.run;
  if (run === undefined) return null;
  return (
    <p className="r4-app-run">
      <span className="r4-app-run-id">Run {run.id}</span>
      <button type="button" className="r4-app-run-open" onClick={() => props.onNavigate(run.route)}>
        Open run and outputs
      </button>
    </p>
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

/** A Task's Thread with nothing in it and nothing coming says so. A Task
 * that waits for an answer shows its Ask card: that is not "nothing". */
function isEmptyTask(taskId: string | undefined, parts: ThreadParts): boolean {
  if (taskId === undefined || parts.phase !== "ready" || parts.ask !== undefined) return false;
  return parts.thread.length === 0 && parts.live.length === 0;
}

/** The breadcrumb and the run line, kept at the top of the scroller. */
function ThreadHead(props: {
  parts: ThreadParts;
  onNavigate: (route: Route) => void;
  head: RefObject<HTMLDivElement | null>;
}): ReactElement | null {
  const { parts } = props;
  if (parts.crumbs.length === 0 && parts.run === undefined) return null;
  return (
    <div className="r4-app-thread-head" ref={props.head}>
      <Breadcrumbs crumbs={parts.crumbs} onNavigate={props.onNavigate} />
      <RunLine run={parts.run} onNavigate={props.onNavigate} />
    </div>
  );
}

/** A Thread that is not on screen yet says why: loading, unreachable,
 * refused or not found, each with the controls that help. */
function ThreadState(props: {
  phase: Exclude<ThreadParts["phase"], "ready">;
  onReload?: () => void;
  onNavigate: (route: Route) => void;
}): ReactElement {
  const { phase } = props;
  if (phase === "loading") {
    return (
      <p className="r4-app-loading" role="status">
        {PHASE_TEXT.loading}
      </p>
    );
  }
  return (
    <div className="r4-app-state" data-phase={phase} role="alert">
      <p>{PHASE_TEXT[phase]}</p>
      {phase === "missing" || props.onReload === undefined ? null : (
        <button type="button" className="r4-app-state-retry" onClick={props.onReload}>
          Retry now
        </button>
      )}
      {phase === "retrying" ? null : (
        <button type="button" className="r4-app-state-back" onClick={() => props.onNavigate({ page: "home" })}>
          Back to conversations
        </button>
      )}
    </div>
  );
}

function ThreadRows(props: {
  parts: ThreadParts;
  label: string;
  focusId?: string;
  onActivate?: (id: string) => void;
  canActivate?: (id: string) => boolean;
  onReload?: () => void;
  onNavigate: (route: Route) => void;
}): ReactElement {
  const { phase } = props.parts;
  if (phase !== "ready") return <ThreadState phase={phase} onReload={props.onReload} onNavigate={props.onNavigate} />;
  return (
    <RowsView
      rows={props.parts.thread}
      focusId={props.focusId}
      onActivate={props.onActivate}
      canActivate={props.canActivate}
      label={props.label}
    />
  );
}

/** Under a turn that failed at the model: the two things the user can do
 * here. */
function TurnRetryRow(props: {
  retry: ThreadParts["retry"];
  onRetryTurn?: (retry: TurnRetry) => void;
  pending: boolean;
  onNavigate: (route: Route) => void;
}): ReactElement | null {
  const { retry, onRetryTurn, pending } = props;
  if (retry === undefined || onRetryTurn === undefined) return null;
  return (
    <div className="r4-app-turn-retry">
      <button
        type="button"
        className="r4-app-turn-retry-send"
        aria-disabled={pending ? "true" : undefined}
        onClick={() => onRetryTurn(retry)}
      >
        Send the message again
      </button>
      <button type="button" className="r4-app-turn-retry-models" onClick={() => props.onNavigate({ page: "models" })}>
        Model Services
      </button>
      {pending ? (
        <span className="r4-app-turn-retry-status" role="status">
          Sending…
        </span>
      ) : null}
    </div>
  );
}

/** The scroller keeps the height of its sticky head free at the top
 * (`scroll-padding-top`), followed through a resize (the breadcrumb wraps
 * when the Thread gets narrower). */
function useHeadRoom(scroller: RefObject<HTMLElement | null>): RefObject<HTMLDivElement | null> {
  const head = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const section = scroller.current;
    const element = head.current;
    if (section === null) return undefined;
    const apply = () => {
      section.style.scrollPaddingTop = element === null ? "" : `${element.offsetHeight}px`;
    };
    apply();
    if (element === null || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(apply);
    observer.observe(element);
    return () => observer.disconnect();
  });
  return head;
}

/** Keeps the end of the Thread in view while the reader is at the end. */
function useFollow(scope: string, tail: string): { ref: RefObject<HTMLElement | null>; onScroll: (event: UIEvent<HTMLElement>) => void } {
  const ref = useRef<HTMLElement>(null);
  const state = useRef({ scope, following: true });
  if (state.current.scope !== scope) state.current = { scope, following: true };
  useLayoutEffect(() => {
    const element = ref.current;
    if (element !== null && state.current.following) element.scrollTop = element.scrollHeight;
  }, [scope, tail]);
  const onScroll = (event: UIEvent<HTMLElement>) => {
    if (event.target === event.currentTarget) state.current.following = atEnd(event.currentTarget);
  };
  return { ref, onScroll };
}

/** Where the focus goes when "Retry now" is taken away under it. */
function useReloadFocus(
  section: RefObject<HTMLElement | null>,
  phase: ThreadParts["phase"],
  onReload: (() => void) | undefined,
  onLoaded: (() => void) | undefined,
): (() => void) | undefined {
  const asked = useRef(false);
  const loaded = useRef(onLoaded);
  loaded.current = onLoaded;
  useEffect(() => {
    if (!asked.current) return;
    const focused = document.activeElement;
    const lost = focused === document.body || focused === section.current;
    if (phase !== "ready") {
      if (lost) section.current?.focus();
      return;
    }
    asked.current = false;
    if (lost) loaded.current?.();
  }, [phase, section]);
  if (onReload === undefined) return undefined;
  return () => {
    asked.current = true;
    onReload();
  };
}

function LiveRegion(props: { live: ThreadParts["live"]; running: boolean; onStop?: () => void }): ReactElement {
  return (
    <div className="r4-app-live" aria-live="polite">
      {props.live.length === 0 ? null : <RowsView rows={props.live} label="Live" />}
      {props.running && props.onStop !== undefined ? (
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

/** What a screen reader hears when an Ask opens: what it is, and the
 * keys that answer it. */
function askStatus(ask: Ask | undefined): string {
  if (ask === undefined) return "";
  return `${askCardLabel(ask)}. ${askCardKeys(askCardFor(undefined, ask, 0), ask)}`;
}

function AskRegion(props: {
  sid: string;
  ask: Ask | undefined;
  taskId?: string;
  taskTitles?: Readonly<Record<string, string>>;
  send: (command: Command) => void;
}): ReactElement {
  const typing = useTyping();
  const { ask } = props;
  const remember = useAskFocusReturn(ask !== undefined);
  const inText = useTextFocus();
  const takeFocus = (): boolean => {
    if (typing()) return false;
    remember();
    return true;
  };
  return (
    <>
      <p className="r4-app-ask-status" role="status">
        {askStatus(ask)}
      </p>
      {ask === undefined ? null : (
        <AskCard
          sid={props.sid}
          ask={ask}
          send={props.send}
          origin={originFor(ask, props.taskId, props.taskTitles)}
          autoFocus={takeFocus}
        />
      )}
      {ask !== undefined && inText ? <p className="r4-app-ask-away">{ASK_AWAY_TEXT}</p> : null}
    </>
  );
}

export function ThreadPane(props: ThreadPaneProps): ReactElement {
  const { parts } = props;
  const follow = useFollow(`${props.sid}\u0000${props.taskId ?? ""}\u0000${props.followEpoch ?? 0}`, tailKey(parts));
  const head = useHeadRoom(follow.ref);
  const reload = useReloadFocus(follow.ref, parts.phase, props.onReload, props.onLoaded);
  return (
    <section
      className="r4-app-thread"
      aria-label={props.label}
      aria-busy={parts.loading ? "true" : undefined}
      tabIndex={parts.phase === "ready" ? undefined : -1}
      ref={follow.ref}
      onScroll={follow.onScroll}
    >
      <ThreadHead parts={parts} onNavigate={props.onNavigate} head={head} />
      <Notice notice={parts.notice} />
      {isEmptyTask(props.taskId, parts) ? <p className="r4-app-empty">{EMPTY_TASK_THREAD}</p> : null}
      <ThreadRows
        parts={parts}
        focusId={props.focusId}
        onActivate={props.onActivate}
        canActivate={props.canActivate}
        label={props.label}
        onReload={reload}
        onNavigate={props.onNavigate}
      />
      <TurnRetryRow
        retry={parts.retry}
        onRetryTurn={props.onRetryTurn}
        pending={props.retryPending === true}
        onNavigate={props.onNavigate}
      />
      <LiveRegion live={parts.live} running={parts.running} onStop={props.onStop} />
      <AskRegion sid={props.sid} ask={parts.ask} taskId={props.taskId} taskTitles={props.taskTitles} send={props.send} />
    </section>
  );
}
