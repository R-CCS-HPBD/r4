/** Native Workspace navigation and R4 conversations. On narrow screens the
 * same aside is a drawer; every service button changes a real Route.
 *
 * The list of conversations has four displays (UX review 2026-12-30,
 * web-next-rubric-16): being loaded, not loaded (with Retry, or with Sign
 * in when the sign-in ended), empty, and its rows. Archive asks once in the row, with the conversation's whole
 * title, before anything is sent (web-next-rubric-15). */

import { type KeyboardEvent, type ReactElement, type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import type { Route } from "../types";
import type { SessionGroup, SessionRow } from "../ui";

/** What is known of the server's list of conversations. */
export type ListState =
  | { kind: "loading" }
  /** `detail`: the server's words; `retrying`: it is being asked again. */
  | { kind: "failed"; detail: string; retrying: boolean }
  /** Not loaded because the sign-in ended: Retry cannot work, Sign in can. */
  | { kind: "signed-out" }
  | { kind: "ready" };

export interface SidebarProps {
  groups: readonly SessionGroup[];
  /** Archived conversations: open only, under their own heading. */
  archived?: readonly SessionRow[];
  /** Default: `ready`. */
  list?: ListState;
  /** Read the list again (the Retry of a list that was not loaded). */
  onRetry?: () => void;
  /** Sign in again (the control of a list in the `signed-out` state). */
  onSignIn?: () => void;
  filter: string;
  route: Route;
  onFilter: (filter: string) => void;
  onOpen: (sid: string) => void;
  /** Called only after the question in the row was confirmed. */
  onArchive: (sid: string) => void;
  archivePending?: (sid: string) => boolean;
  /** What was done last ('Archived "…"'); stays until dismissed. */
  notice?: string;
  onDismissNotice?: () => void;
  onNavigate: (route: Route) => void;
  onNew: () => void;
  /** New conversation was pressed and the server is being asked. */
  creating?: boolean;
  open: boolean;
  onClose: () => void;
  error?: string;
}

const LIST_LOADING = "Loading conversations…";
const LIST_FAILED = "The list of conversations could not be loaded.";
const LIST_SIGNED_OUT = "Sign in again to see your conversations.";

function RowButton({ row, onOpen }: { row: SessionRow; onOpen: (sid: string) => void }): ReactElement {
  return (
    <button
      type="button"
      className={row.current ? "r4-session r4-current" : "r4-session"}
      data-sid={row.sid}
      aria-current={row.current ? "page" : undefined}
      onClick={() => onOpen(row.sid)}
    >
      <span className="r4-session-title" title={row.title}>{row.title}</span>
      {row.counts !== "" ? <span className="r4-session-counts">{row.counts}</span> : null}
      {row.question !== undefined ? <span className="r4-session-question" title={row.question}>{row.question}</span> : null}
    </button>
  );
}

/** The question of Archive: nothing is sent before `onConfirm`. Cancel has
 * the focus, so a second Enter or click where Archive was changes nothing. */
function ArchiveQuestion({ row, onConfirm, onCancel }: { row: SessionRow; onConfirm: () => void; onCancel: () => void }): ReactElement {
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => cancel.current?.focus(), []);
  function onKeyDown(event: KeyboardEvent<HTMLElement>): void {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    onCancel();
  }
  const question = `Archive “${row.title}”?`;
  return (
    <div className="r4-session-ask" role="group" aria-label={question} data-ask-archive={row.sid} onKeyDown={onKeyDown}>
      <p>
        <strong>{question}</strong> It moves to Archived at the end of this list. It cannot be restored from this app.
      </p>
      <div className="r4-session-ask-actions">
        <button type="button" className="r4-session-ask-confirm" onClick={onConfirm}>
          Archive
        </button>
        <button type="button" className="r4-session-ask-cancel" ref={cancel} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

interface ItemProps {
  row: SessionRow;
  onOpen: (sid: string) => void;
  pending: boolean;
  asking: boolean;
  onAsk: (sid: string | undefined) => void;
  onArchive: (sid: string) => void;
}

/** A row, its Archive button and, once that was pressed, the question.
 * The button and the call of `onArchive` stay in this function: the
 * repository's source contract of the archive seam reads them here
 * (tests/test_web_workspace_archive_contract.py). */
function Item({ row, onOpen, onArchive, pending, asking, onAsk }: ItemProps): ReactElement {
  const confirm = () => {
    onAsk(undefined);
    onArchive(row.sid);
  };
  // Not the `disabled` attribute while the server is asked: a disabled
  // button drops the focus it holds. `aria-disabled` says the same, and
  // the click does nothing.
  return (
    <li>
      <RowButton row={row} onOpen={onOpen} />
      <button
        type="button"
        className="r4-session-archive"
        data-archive-sid={row.sid}
        aria-label={`${pending ? "Archiving" : "Archive"} ${row.title}`}
        aria-busy={pending}
        aria-disabled={pending}
        aria-expanded={asking}
        onClick={(event) => {
          event.stopPropagation();
          if (!pending) onAsk(asking ? undefined : row.sid);
        }}
      >
        {pending ? "Archiving…" : "Archive"}
      </button>
      {asking && !pending ? <ArchiveQuestion row={row} onConfirm={confirm} onCancel={() => onAsk(undefined)} /> : null}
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
      <ServiceButton label="Media review" name="media" current={route.page === "media"} target={{ page: "media" }} onNavigate={onNavigate} />
    </nav>
  );
}

/** The list was not loaded: says so, offers Retry, keeps the server's
 * words secondary. Never shown together with "No conversations yet". */
function ListFailed({ list, onRetry, onGone }: { list: Extract<ListState, { kind: "failed" }>; onRetry?: () => void; onGone: () => void }): ReactElement {
  const box = useRef<HTMLDivElement>(null);
  // Retry by keyboard: when the list loads this box goes away with the
  // focus on its button. Its cleanup runs while the box is still in the
  // page, so it can tell the Sidebar to give the focus a place.
  useLayoutEffect(() => {
    const element = box.current;
    return () => {
      if (element?.contains(document.activeElement) === true) onGone();
    };
  }, [onGone]);
  return (
    <div className="r4-app-list-failed" role="alert" ref={box}>
      <p>{LIST_FAILED}</p>
      <button
        type="button"
        className="r4-app-list-retry"
        aria-busy={list.retrying}
        aria-disabled={list.retrying}
        onClick={() => {
          if (!list.retrying) onRetry?.();
        }}
      >
        {list.retrying ? "Loading…" : "Retry"}
      </button>
      {list.detail !== "" ? (
        <details className="r4-app-list-detail">
          <summary>Details</summary>
          {list.detail}
        </details>
      ) : null}
    </div>
  );
}

/** The list was not loaded because the sign-in ended: the one step that
 * works is Sign in (Retry would be refused again). */
function ListSignedOut({ onSignIn }: { onSignIn?: () => void }): ReactElement {
  return (
    <div className="r4-app-list-failed" role="alert" data-reason="signed-out">
      <p>{LIST_SIGNED_OUT}</p>
      {onSignIn !== undefined ? (
        <button type="button" className="r4-app-list-signin" onClick={onSignIn}>
          Sign in
        </button>
      ) : null}
    </div>
  );
}

interface ListNoteProps {
  list: ListState;
  shown: number;
  filter: string;
  onRetry?: () => void;
  onSignIn?: () => void;
  /** The failed box went away while it held the focus. */
  onFailedGone: () => void;
}

/** What stands in the place of rows: loading, failed, signed out, empty
 * or no match. Null when there are rows to show and the list is ready. */
function ListNote(props: ListNoteProps): ReactElement | null {
  const { list } = props;
  if (list.kind === "failed") return <ListFailed list={list} onRetry={props.onRetry} onGone={props.onFailedGone} />;
  if (list.kind === "signed-out") return <ListSignedOut onSignIn={props.onSignIn} />;
  if (props.shown > 0) return null;
  if (list.kind === "loading") return <p className="r4-app-empty" role="status">{LIST_LOADING}</p>;
  return <p className="r4-app-empty">{props.filter.trim() === "" ? "No conversations yet" : "No match"}</p>;
}

/** Archived conversations: closed until asked for, open while a filter
 * matches one (so a search finds what was archived). Open only.
 *
 * While a filter is typed the group is open whatever was chosen, so its
 * heading is then plain text: a button that could not close it would be a
 * control that does nothing. */
function Archived({ rows, filter, onOpen }: { rows: readonly SessionRow[]; filter: string; onOpen: (sid: string) => void }): ReactElement | null {
  const [opened, setOpened] = useState(false);
  if (rows.length === 0) return null;
  const filtering = filter.trim() !== "";
  const expanded = opened || filtering;
  const heading = `Archived (${rows.length})`;
  return (
    <section className="r4-session-group r4-session-archived" data-group="archived">
      <h3>
        {filtering ? (
          heading
        ) : (
          <button type="button" className="r4-session-archived-toggle" aria-expanded={expanded} onClick={() => setOpened(!expanded)}>
            {heading}
          </button>
        )}
      </h3>
      {expanded ? (
        <ul>
          {rows.map((row) => (
            <li key={row.sid}>
              <RowButton row={row} onOpen={onOpen} />
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/** What was done last, until dismissed. It takes the focus when the focus
 * was lost with the row that went away. */
function Notice({ text, onDismiss }: { text: string; onDismiss?: () => void }): ReactElement {
  const dismiss = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const active = document.activeElement;
    if (active === null || active === document.body) dismiss.current?.focus();
  }, [text]);
  return (
    <div className="r4-app-sidebar-notice">
      <p role="status">{text}</p>
      <button type="button" className="r4-app-notice-dismiss" ref={dismiss} onClick={onDismiss}>
        Dismiss
      </button>
    </div>
  );
}

/** Which row's Archive question is open. When it closes without an
 * answer the focus goes back to that row's Archive button. */
function useArchiveQuestion(aside: RefObject<HTMLElement | null>): [string | undefined, (sid: string | undefined) => void] {
  const [asking, setAsking] = useState<string>();
  const before = useRef<string>(undefined);
  useLayoutEffect(() => {
    const closed = before.current;
    before.current = asking;
    if (closed === undefined || asking !== undefined) return;
    const button = [...(aside.current?.querySelectorAll<HTMLElement>("[data-archive-sid]") ?? [])].find(
      (candidate) => candidate.dataset.archiveSid === closed,
    );
    button?.focus();
  }, [asking, aside]);
  return [asking, setAsking];
}

/** Gives the focus a place when the failed box went away while it held
 * it (Retry by keyboard, then the list loaded): the first conversation,
 * or the filter field when there is none. Returns what the box calls. */
function useFocusAfterRetry(aside: RefObject<HTMLElement | null>): () => void {
  const lost = useRef(false);
  useLayoutEffect(() => {
    if (!lost.current) return;
    lost.current = false;
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    (aside.current?.querySelector<HTMLElement>("button[data-sid]") ?? aside.current?.querySelector<HTMLElement>(".r4-app-filter"))?.focus();
  });
  return useCallback(() => {
    lost.current = true;
  }, []);
}

/** A control of a conversation's row: the row itself or its Archive. */
interface RowControl {
  node: HTMLElement;
  attribute: "sid" | "archiveSid";
  sid: string;
}

function rowControl(target: EventTarget | null): RowControl | undefined {
  if (!(target instanceof HTMLElement)) return undefined;
  const { sid, archiveSid } = target.dataset;
  if (sid !== undefined) return { node: target, attribute: "sid", sid };
  return archiveSid === undefined ? undefined : { node: target, attribute: "archiveSid", sid: archiveSid };
}

function sameControl(aside: HTMLElement | null, was: RowControl): HTMLElement | undefined {
  const selector = was.attribute === "sid" ? "button[data-sid]" : "[data-archive-sid]";
  return [...(aside?.querySelectorAll<HTMLElement>(selector) ?? [])].find((candidate) => candidate.dataset[was.attribute] === was.sid);
}

/**
 * Keeps the focus on a conversation's row when the row moves to another
 * group: a look in the background finds that it waits for the user
 * (lib/peek.ts), the row is drawn anew under "Needs you", and the focus
 * it held would fall to the page. The same control of the same
 * conversation takes it again.
 *
 * Only a control that was taken out of the page while it held the focus
 * counts: one the user left (a click elsewhere, Tab) is forgotten.
 */
function useRowFocus(aside: RefObject<HTMLElement | null>): void {
  const held = useRef<RowControl>(undefined);
  useEffect(() => {
    const element = aside.current;
    if (element === null) return undefined;
    const onFocusIn = (event: FocusEvent): void => {
      held.current = rowControl(event.target);
    };
    // A browser reports the loss of focus of a control that is being
    // taken out while it is still in the page, so the question "was it
    // left, or taken out?" is answered after the change that is under way.
    const onFocusOut = (): void => {
      const was = held.current;
      queueMicrotask(() => {
        if (held.current === was && was?.node.isConnected === true) held.current = undefined;
      });
    };
    element.addEventListener("focusin", onFocusIn);
    element.addEventListener("focusout", onFocusOut);
    return () => {
      element.removeEventListener("focusin", onFocusIn);
      element.removeEventListener("focusout", onFocusOut);
    };
  }, [aside]);
  useLayoutEffect(() => {
    const was = held.current;
    if (was === undefined || was.node.isConnected) return;
    held.current = undefined;
    const active = document.activeElement;
    if (active === null || active === document.body) sameControl(aside.current, was)?.focus();
  });
}

function Head(props: SidebarProps): ReactElement {
  return (
    <div className="r4-app-sidebar-head">
      <button type="button" className="r4-app-new" aria-busy={props.creating === true} onClick={props.onNew}>
        {props.creating === true ? "Starting a conversation…" : "New conversation"}
      </button>
      <input
        type="search"
        className="r4-app-filter"
        aria-label="Filter conversations"
        placeholder="Filter"
        value={props.filter}
        onChange={(event) => props.onFilter(event.target.value)}
      />
    </div>
  );
}

function shownRows(props: SidebarProps): number {
  return props.groups.length + (props.archived?.length ?? 0);
}

export function Sidebar(props: SidebarProps): ReactElement {
  const aside = useRef<HTMLElement>(null);
  const [asking, ask] = useArchiveQuestion(aside);
  const failedGone = useFocusAfterRetry(aside);
  useRowFocus(aside);
  function onKeyDown(event: KeyboardEvent<HTMLElement>): void {
    if (event.key !== "Escape" || !props.open) return;
    event.preventDefault();
    props.onClose();
  }

  return (
    <aside className="r4-app-sidebar" ref={aside} data-open={props.open ? "true" : "false"} aria-label="Workspace" onKeyDown={onKeyDown}>
      <Services route={props.route} onNavigate={props.onNavigate} />
      <Head {...props} />
      {props.error ? <p className="r4-app-sidebar-error" role="status">{props.error}</p> : null}
      {props.notice !== undefined ? <Notice text={props.notice} onDismiss={props.onDismissNotice} /> : null}
      <ListNote
        list={props.list ?? { kind: "ready" }}
        shown={shownRows(props)}
        filter={props.filter}
        onRetry={props.onRetry}
        onSignIn={props.onSignIn}
        onFailedGone={failedGone}
      />
      {props.groups.map((group) => (
        <section key={group.id} className="r4-session-group" data-group={group.id}>
          <h3>{group.title}</h3>
          <ul>
            {group.rows.map((row) => (
              <Item
                key={row.sid}
                row={row}
                onOpen={props.onOpen}
                onArchive={props.onArchive}
                pending={props.archivePending?.(row.sid) ?? false}
                asking={asking === row.sid}
                onAsk={ask}
              />
            ))}
          </ul>
        </section>
      ))}
      <Archived rows={props.archived ?? []} filter={props.filter} onOpen={props.onOpen} />
    </aside>
  );
}
