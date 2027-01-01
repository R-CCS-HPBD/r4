/**
 * The web app (plan section 5, lane UX-W2): sign-in gate, account bar,
 * session sidebar, the Thread with its live line, Ask card and composer,
 * and the Activity panel (Task tree, and a Task's Thread beside the
 * conversation). Thin wiring written by the lane: every decision is in a
 * pure module under lib/ or in @r4/console-ui.
 *
 *   <div class="r4-app" data-drawer data-panel>
 *     <AccountBar/>
 *     <Sidebar/>
 *     <main class="r4-app-centre">  Home | Conversation
 *     <aside class="r4-app-panel">   Activity (when open): a head with the
 *                                    Close button, the Task tree, a Task's Thread
 *
 * The Activity panel (UX review 2026-12-30, web-next-rubric-06): in the
 * narrow layout it takes the conversation's place, so it must always be
 * closable. It closes by its Close button, by Escape anywhere inside it,
 * by Escape / ArrowLeft in the tree, and, when narrow, by Escape while the
 * focus is on the page itself (no control has it: after a click on text,
 * a deep link, Back, or a row of the conversation that opened a Task) and
 * by going to a session (a breadcrumb, a row of the drawer, Back). Closing
 * gives the focus back to the Activity button. While the drawer is open it
 * lies over the panel, so that Escape closes the drawer and leaves the
 * panel: the key acts on the layer the user sees.
 *
 * Keys, commands and focus (UX review 2026-12-30, web-next-rubric-05,
 * -rubric-36, web-next-persona-03): the page's keys are lib/keys.ts
 * (`?` Keys overlay, Ctrl+K the conversation filter, Alt+T Activity, `/`
 * the message box); the message box's commands are lib/commands.ts; New
 * chat and opening a conversation put the focus in the message box; the
 * account bar starts with a skip link to it. What is typed between the
 * press and the moment the message box is there is kept and put into it
 * (lib/type-ahead.ts); New chat runs once however often it is pressed
 * while the server is asked.
 */

import { type KeyboardEvent, type ReactElement, type ReactNode, type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { AccountBar } from "./components/AccountBar";
import { CommandMenu, useCommandMenu } from "./components/CommandMenu";
import { KeysOverlay } from "./components/KeysOverlay";
import { type ListState, Sidebar } from "./components/Sidebar";
import { SendAlert } from "./components/SendAlert";
import { ThreadPane } from "./components/ThreadPane";
import type { AppEnv } from "./env";
import { MediaPage } from "./media/MediaPage";
import { ModelServicesPage } from "./models/ModelServicesPage";
import { WorkflowWorkbenchPage } from "./workflows/WorkflowWorkbenchPage";
import {
  type SessionListHook,
  useAuth,
  useBackgroundFollow,
  useColumns,
  useComposer,
  useExpand,
  useNow,
  useRoute,
  useScopedEnv,
  useSessionList,
  useStore,
} from "./hooks";
import { activation } from "./lib/activate";
import { COMPOSER_INPUT } from "./lib/ask-focus";
import { COMMAND_NAMES, NOTHING_TO_STOP, noCommandText, venueLifecycleCommand, venueLifecycleNotice } from "./lib/commands";
import { composerAction, createOutcome, documentTitle, panelAfter, taskAction } from "./lib/effects";
import { PROBE_TEXT } from "./lib/measure";
import { type Arrival, composerBox, mayFocusBox, modalOpen, useArrivalFocus, useByKeys, usePageKeys } from "./lib/page-keys";
import { type KeptText, type TypeAhead, useTypeAhead, useTypedAhead } from "./lib/type-ahead";
import { expiryLabel, sessionIdentity } from "./lib/auth";
import { isDrawerKey, useDrawerEscape } from "./lib/drawer";
import { type CreateFailure, type SendNotice, beforeRetry, createFailure, holdsUnsent, noticesFor, putBack, restorable } from "./lib/outcome";
import { routePath, routeSid } from "./lib/route";
import { archivedRows, followCandidates, sidebarGroups } from "./lib/sidebar";
import { threadParts, threadPhase } from "./lib/thread";
import { type Outbox, useOutbox } from "./outbox";
import type { AppAction, AuthSession, Route, ThreadPhase, TurnRetry } from "./types";
import { AUTH_LOGIN_PATH, SESSION_LIST_LIMIT } from "./types";
import {
  type Command,
  type CommandResult,
  type ComposerEffect,
  type ComposerState,
  type ConsoleState,
  type ConsoleStore,
  type SessionGroup,
  type SessionView,
  Composer,
  TaskTree,
  composerInput,
  initialTaskList,
  sessionView,
  tasksOf,
  useConsoleState,
} from "./ui";

export interface AppProps {
  env: AppEnv;
}

export function App({ env }: AppProps): ReactElement {
  const { status, signOut, selectProject } = useAuth(env);
  const identity = status.kind === "signed-in" ? sessionIdentity(status.session) : undefined;
  const chosen = useProjectFocus(identity);
  if (status.kind === "signed-in") {
    return (
      <Console
        key={identity}
        env={env}
        session={status.session}
        onSignOut={signOut}
        onProject={(project) => {
          chosen();
          selectProject(project);
        }}
      />
    );
  }
  return <Gate env={env} status={status.kind} message={status.kind === "error" ? status.message : undefined} />;
}

/** Choosing a project draws the whole page again for that project, the
 * Project control included: the focus it had is given to the new one,
 * not left on the page (web-next-rubric-36). `identity` names the user and
 * project on screen; the returned function is called when the user
 * chooses. */
function useProjectFocus(identity: string | undefined): () => void {
  const chose = useRef(false);
  useEffect(() => {
    if (chose.current) document.querySelector<HTMLElement>("select.r4-app-project")?.focus();
  }, [identity]);
  // A choice that changed nothing is forgotten with the next render.
  useEffect(() => {
    chose.current = false;
  });
  return useCallback(() => {
    chose.current = true;
  }, []);
}

/** The words of the gate for each state it is in. */
function GateState({ status, message }: { status: GateProps["status"]; message?: string }): ReactElement | null {
  if (status === "loading") return <p>Loading…</p>;
  if (status === "signing-out") return <p role="status">Signing out…</p>;
  if (status === "error") return <p role="alert">{message}</p>;
  return null;
}

interface GateProps {
  env: AppEnv;
  status: "loading" | "signing-out" | "signed-out" | "error";
  message?: string;
}

/** The page of a visitor who is not signed in: what the service is, which
 * account to use, and the one control (web-next-rubric-24). */
function Gate(props: GateProps): ReactElement {
  const signIn = () => props.env.assign(AUTH_LOGIN_PATH);
  const pending = props.status === "loading" || props.status === "signing-out";
  return (
    <main className="r4-app-gate" data-status={props.status}>
      <h1>R4 Workspace</h1>
      <p className="r4-app-gate-purpose">
        R4 is an assistant for research work: conversations with AI models, workflows on the cluster, and their results.
      </p>
      <GateState status={props.status} message={props.message} />
      {pending ? null : (
        <>
          <p className="r4-app-gate-account">Sign in with your institute account.</p>
          <button type="button" className="r4-app-signin" onClick={signIn}>
            Sign in
          </button>
        </>
      )}
    </main>
  );
}

interface ConsoleProps {
  env: AppEnv;
  session: AuthSession;
  onSignOut: () => void;
  onProject: (project: string) => void;
}

function Console({ env: rootEnv, session, onSignOut, onProject }: ConsoleProps): ReactElement {
  const env = useScopedEnv(rootEnv, session.project);
  const store = useStore(env, session);
  const [route, navigate] = useRoute(env);
  useOutputsArrival(route);
  const sid = routeSid(route);
  const state = useConsoleState(store, sid);
  const now = useNow(env);
  const outbox = useOutbox(store, expiryLabel(session, now) === "expired");
  const list = useSessionList(env, session, outbox.onStatus);
  const listed = useListed(state, sid, list);
  useListAfterSignIn(list, outbox.signInEnded);
  const [filter, setFilter] = useState("");
  const routeRef = useRef(route);
  routeRef.current = route;
  const [drawer, setDrawer] = useState(false);
  const panel = usePanel(env, route, navigate);
  const { sendFrom, request } = outbox;
  const send = useCallback((command: Command) => sendFrom("conversation", command), [sendFrom]);
  const panelSend = useCallback((command: Command) => void sendFrom("panel", command), [sendFrom]);
  const closePanel = panel.close;
  const perform = useCallback(
    (action: AppAction) => performAction(action, navigate, panelSend, closePanel),
    [navigate, panelSend, closePanel],
  );
  const closeDrawer = useCallback(() => setDrawer(false), []);
  const arrivals = useArrivals(navigate, closeDrawer);
  const create = useCreate(request, send, arrivals, list.refresh);
  const [typed, setTyped] = useState(false);
  const keepsPage = typed || holdsUnsent(outbox.notices);
  const signIn = useSignIn(env, keepsPage);
  const failures: Failures = { outbox, listed, signIn, onTyped: setTyped };
  useEffect(() => {
    env.setTitle(documentTitle(state, route, listed));
  }, [env, state, route, listed]);
  const shown = useRef<readonly SessionGroup[]>([]);
  const titleOf = useCallback((row: string) => titleIn(shown.current, row), []);
  const archive = useArchive({ store, learn: outbox.learn, navigate, refresh: list.refresh, route: routeRef, titleOf });
  useBackgroundFollow(store, followCandidates(list.sessions, { currentSid: sid, skip: archive.archived }), sid);
  const hidden = (row: SessionGroup["rows"][number]): boolean => archive.archived.has(row.sid) || isListed(list.archived, row.sid);
  const groups = withoutArchived(sidebarGroups(state.view, list.sessions, { currentSid: sid, filter }), hidden);
  shown.current = groups;
  const go = (next: Route) => {
    setDrawer(false);
    panel.arrive(next);
    navigate(next);
  };
  const open = (next: string) => {
    arrivals.opened();
    go({ page: "session", sid: next });
  };
  const activity = panel.open && sid !== undefined;
  const { shell, keys } = useShell({ arrivals, create, panel, go, drawer, setDrawer, hasSession: sid !== undefined });
  const escapeDrawer = useDrawerEscape(drawer, setDrawer);
  usePageEscape(drawer, escapeDrawer, activity && panel.narrow, closePanel);
  return (
    <div className="r4-app" data-drawer={drawer ? "open" : "closed"} data-panel={activity ? "open" : "closed"}>
      <AccountBar
        session={session}
        now={now}
        drawerOpen={drawer}
        onMenu={() => setDrawer(!drawer)}
        onLogout={onSignOut}
        onProject={onProject}
        signInEnded={outbox.signInEnded}
        keepsPage={keepsPage}
        onSignIn={signIn}
        skipLabel={skipLabel(sid)}
        onSkip={skipToContent}
        compact={panel.narrow}
      />
      <Sidebar
        groups={groups}
        archived={archivedRows([...list.sessions, ...list.archived], archive.archived, { currentSid: sid, filter })}
        list={listState(list, outbox.signInEnded)}
        onRetry={list.refresh}
        onSignIn={signIn}
        notice={archive.notice}
        onDismissNotice={archive.dismiss}
        filter={filter}
        route={route}
        onFilter={setFilter}
        onOpen={open}
        onArchive={archive.run}
        archivePending={archive.pending}
        onNavigate={go}
        onNew={shell.newChat}
        creating={create.busy}
        open={drawer}
        onClose={escapeDrawer}
        error={archive.error ?? failureAt(create.failure, "sidebar")?.sentence}
      />
      <WorkspaceCentre route={route} kept={<KeptLine typed={arrivals.typed} />}>
        <WorkspaceContent
          route={route}
          env={env}
          session={session}
          state={state}
          sid={sid}
          now={now}
          send={send}
          navigate={navigate}
          panel={panel}
          failures={failures}
          shell={shell}
          onNew={(draft) => create.run("home", draft)}
          narrow={panel.narrow}
          creating={create.busy}
          createFailure={failureAt(create.failure, "home")}
        />
      </WorkspaceCentre>
      {activity ? (
        <Activity
          state={state}
          sid={sid}
          route={route}
          now={now}
          send={panelSend}
          perform={perform}
          navigate={navigate}
          panel={panel}
          failures={failures}
        />
      ) : null}
      <KeysLayer keys={keys} />
    </div>
  );
}

/** What the user typed while no message box could take it, shown for as
 * long as it is kept (lib/type-ahead.ts): nobody types blind, and after a
 * New chat that failed the text is seen to be still there (D3). Only the
 * sentence is announced, not every key.
 *
 * It is the first element of the page's content. While keys are kept it
 * lies over the page (a moment, until the message box is there); text
 * that waits for the next conversation (`data-held="true"`) is a line of
 * the page above its heading, so it covers nothing. */
function KeptLine({ typed }: { typed: TypeAhead }): ReactElement {
  const kept = typed.shown();
  return (
    <div className="r4-app-kept" data-shown={kept === undefined ? "false" : "true"} data-held={kept?.held === true ? "true" : "false"}>
      <span role="status">{kept === undefined ? "" : keptSentence(kept)}</span>
      {kept === undefined ? null : <q className="r4-app-kept-text">{kept.text}</q>}
    </div>
  );
}

/** An example the user pressed is their request, not something they
 * typed. */
function keptSentence(kept: KeptText): string {
  if (!kept.held) return "What you type is kept. It will be in the message box when the conversation is open:";
  const what = kept.chosen ? "Your request" : "What you typed";
  return `${what} is kept. It will be in the message box of the next conversation you open:`;
}

/** The content of the page: the skip link's target (app.css gives it no
 * outline: it is not a control). */
const MAIN_ID = "r4-app-main";

function skipLabel(sid: string | undefined): string {
  return sid === undefined ? "Skip to content" : "Skip to conversation";
}

function KeysLayer({ keys }: { keys: KeysHook }): ReactElement | null {
  return keys.open ? <KeysOverlay onClose={keys.hide} /> : null;
}

/** The skip link: the message box when there is one, else the content.
 * The content is focusable only for that moment: a click on its text
 * must go on leaving the focus on the page, as before. */
function skipToContent(): void {
  const box = composerBox();
  if (box === undefined) focusMain();
  else box.focus();
}

function focusMain(): void {
  const main = document.getElementById(MAIN_ID);
  if (main === null) return;
  main.setAttribute("tabindex", "-1");
  main.addEventListener("blur", () => main.removeAttribute("tabindex"), { once: true });
  main.focus();
}

/** A command took the user to another page: the message box that had the
 * focus is gone, so the page's content takes it once it is on screen. */
function useContentFocus(): () => void {
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    if (asked > 0) focusMain();
  }, [asked]);
  return useCallback(() => setAsked((count) => count + 1), []);
}

/** The groups of the list without the conversations archived here
 * (`hidden`). */
function withoutArchived(groups: readonly SessionGroup[], hidden: (row: SessionGroup["rows"][number]) => boolean): SessionGroup[] {
  return groups.flatMap((group) => {
    const rows = group.rows.filter((row) => !hidden(row));
    return rows.length === 0 ? [] : [{ ...group, rows }];
  });
}

/** The title the Sidebar shows for `sid`: the words Archive's messages
 * use. The id itself for a row that is not shown. */
function titleIn(groups: readonly SessionGroup[], sid: string): string {
  for (const group of groups) {
    const row = group.rows.find((candidate) => candidate.sid === sid);
    if (row !== undefined) return row.title;
  }
  return sid;
}

/** What the sidebar shows of the server's list: loading, failed (with the
 * server's words and whether Retry is under way), signed out (the list
 * failed and the sign-in ended: Retry would be refused again, so the step
 * offered is Sign in) or ready. Rows read before a later failure stay;
 * "ready" then is not claimed. */
function listState(list: SessionListHook, signInEnded: boolean): ListState {
  if (list.error === undefined) return list.loaded ? { kind: "ready" } : { kind: "loading" };
  return signInEnded ? { kind: "signed-out" } : { kind: "failed", detail: list.error, retrying: list.loading };
}

/** The list that failed while the sign-in had ended is read again once
 * the server accepts the user again (they signed in in another tab). */
function useListAfterSignIn(list: SessionListHook, signInEnded: boolean): void {
  const was = useRef(signInEnded);
  const { error, refresh } = list;
  useEffect(() => {
    const back = was.current && !signInEnded;
    was.current = signInEnded;
    if (back && error !== undefined) refresh();
  }, [signInEnded, error, refresh]);
}

/** The requests for a conversation (lib/page-keys.ts `Arrival`), and what
 * is typed while one is on its way (lib/type-ahead.ts). */
interface Arrivals {
  arrival: Arrival;
  /** Was the last thing the user did a key or a pointer (`useByKeys`). */
  byKeys: { current: boolean };
  typed: TypeAhead;
  /** New chat was pressed: keep what is typed from now. `draft`: the
   * example request it was started with (put into the box, unsent). */
  asked: (draft?: string) => void;
  /** The chat was created: go to it. */
  created: (next: Route) => void;
  /** It was not: what was typed goes to the conversation on screen, or
   * waits for the next one. */
  failed: () => void;
  /** A row of the list was pressed (the mount then goes to it). */
  opened: () => void;
}

function useArrivals(navigate: (route: Route) => void, closeDrawer: () => void): Arrivals {
  const [arrival, setArrival] = useState<Arrival>({ key: 0, fresh: false });
  const count = useRef(0);
  const byKeys = useByKeys();
  const typed = useTypeAhead();
  const arrive = useCallback(
    (fresh: boolean) => {
      count.current += 1;
      typed.bind(count.current);
      setArrival({ key: count.current, fresh });
    },
    [typed],
  );
  const created = useCallback(
    (next: Route) => {
      arrive(true);
      closeDrawer();
      navigate(next);
    },
    [arrive, closeDrawer, navigate],
  );
  const opened = useCallback(() => {
    // After a touch the message box will not take the focus: no keys follow.
    if (mayFocusBox(byKeys.current)) typed.start();
    arrive(false);
  }, [arrive, byKeys, typed]);
  const failed = useCallback(() => typed.fail(count.current), [typed]);
  return { arrival, byKeys, typed, asked: typed.start, created, failed, opened };
}

/** What the conversation needs from the shell around it. */
interface Shell {
  arrivals: Arrivals;
  showKeys: () => void;
  /** New chat, from the sidebar. */
  newChat: () => void;
  /** The commands the shell runs, by name (lib/commands.ts); `/stop` is
   * the conversation's own. */
  run: Readonly<Record<string, () => void>>;
}

interface ShellParts {
  arrivals: Arrivals;
  create: CreateHook;
  panel: Panel;
  go: (next: Route) => void;
  drawer: boolean;
  setDrawer: (open: boolean) => void;
  /** A conversation is on screen (Activity is its panel). */
  hasSession: boolean;
}

/** The shell's commands and the page's keys (lib/keys.ts), and the Keys
 * overlay they open. */
function useShell(parts: ShellParts): { shell: Shell; keys: KeysHook } {
  const { create, panel, go, setDrawer } = parts;
  const keys = useKeysOverlay();
  const findConversation = useFilterFocus(parts.drawer, setDrawer, panel.narrow);
  const focusContent = useContentFocus();
  const goToPage = (page: "models" | "workflows" | "media") => {
    go({ page });
    focusContent();
  };
  // The drawer stays open until the session exists: a New chat that did
  // not go through says so beside the button that was pressed.
  const newChat = () => create.run("sidebar");
  const shell: Shell = {
    arrivals: parts.arrivals,
    showKeys: keys.show,
    newChat,
    run: {
      help: keys.show,
      new: () => {
        // Narrow: the drawer shows what New chat says when it fails.
        if (panel.narrow) setDrawer(true);
        newChat();
      },
      conversations: findConversation,
      activity: panel.toggle,
      models: () => goToPage("models"),
      workflows: () => goToPage("workflows"),
      media: () => goToPage("media"),
    },
  };
  usePageKeys({
    keys: keys.show,
    filter: findConversation,
    activity: parts.hasSession ? panel.toggle : undefined,
    slash: () => composerBox()?.focus(),
  });
  return { shell, keys };
}

interface KeysHook {
  open: boolean;
  show: () => void;
  hide: () => void;
}

/** The Keys overlay: open or not. Closing gives the focus back to what
 * had it, else to the message box, never to the page. */
function useKeysOverlay(): KeysHook {
  const [open, setOpen] = useState(false);
  const origin = useRef<Element | null>(null);
  const show = useCallback(() => {
    if (document.activeElement?.closest(".r4-app-keys") === null) origin.current = document.activeElement;
    setOpen(true);
  }, []);
  const hide = useCallback(() => setOpen(false), []);
  const wasOpen = useRef(false);
  useEffect(() => {
    const closed = wasOpen.current && !open;
    wasOpen.current = open;
    if (!closed) return;
    const from = origin.current;
    origin.current = null;
    if (from instanceof HTMLElement && from.isConnected && from !== document.body) from.focus();
    if (document.activeElement === document.body) composerBox()?.focus();
  }, [open]);
  return { open, show, hide };
}

const FILTER = ".r4-app-filter";

/** Is the focus where a closed drawer leaves it: still on the filter
 * (which is hidden with the drawer) or already on the page? */
function leftInDrawer(): boolean {
  const active = document.activeElement;
  return active === null || active === document.body || active.matches(FILTER);
}

/** "Find a conversation": the filter takes the focus. In the narrow
 * layout the list is a drawer: it opens first, and the filter takes the
 * focus once it is on screen. When that drawer is closed again without a
 * choice (Escape, the menu button's place taken by the page), the focus
 * goes back to what had it, else to the message box, not to the page
 * (web-next-rubric-36). */
function useFilterFocus(drawer: boolean, setDrawer: (open: boolean) => void, narrow: boolean): () => void {
  const [asked, setAsked] = useState(0);
  const origin = useRef<Element | null>(null);
  useEffect(() => {
    if (asked > 0) document.querySelector<HTMLElement>(FILTER)?.focus();
  }, [asked]);
  useEffect(() => {
    const from = origin.current;
    if (drawer || from === null) return;
    origin.current = null;
    if (!leftInDrawer()) return;
    if (from instanceof HTMLElement && from.isConnected) from.focus();
    else composerBox()?.focus();
  }, [drawer]);
  return useCallback(() => {
    if (narrow) {
      if (!drawer) origin.current = document.activeElement ?? document.body;
      setDrawer(true);
    }
    setAsked((count) => count + 1);
  }, [drawer, setDrawer, narrow]);
}

/** What the panes need to show a failure and its next step. */
interface Failures {
  outbox: Outbox;
  /** Is the session on screen in the server's list (`useListed`)? */
  listed: boolean | undefined;
  signIn: () => void;
  /** The composer on screen holds text (or no longer does). */
  onTyped: (typed: boolean) => void;
}

/** Sign in again. While something typed is unsent (`keepsPage`) the
 * sign-in page opens in a new tab, so that nothing typed is lost: the app
 * works again with the first command the server accepts. Else, and when
 * the browser opened no tab, the sign-in page replaces this one. */
function useSignIn(env: AppEnv, keepsPage: boolean): () => void {
  return useCallback(() => {
    if (keepsPage && env.open(AUTH_LOGIN_PATH)) return;
    env.assign(AUTH_LOGIN_PATH);
  }, [env, keepsPage]);
}

/** Where New chat was pressed: its failure shows there. */
type CreatePlace = "home" | "sidebar";

interface PlacedCreateFailure extends CreateFailure {
  place: CreatePlace;
}

function failureAt(failure: PlacedCreateFailure | undefined, place: CreatePlace): PlacedCreateFailure | undefined {
  return failure?.place === place ? failure : undefined;
}

function isListed(rows: readonly { sid: string }[], sid: string | undefined): boolean {
  return rows.some((row) => row.sid === sid);
}

/** Does the server's list have `sid`: true, false, or undefined when the
 * list cannot tell (not read yet, failed, or cut at its limit). */
function listedIn(list: SessionListHook, sid: string | undefined): boolean | undefined {
  if (isListed(list.sessions, sid) || isListed(list.archived, sid)) return true;
  if (!list.loaded || list.error !== undefined || list.sessions.length >= SESSION_LIST_LIMIT) return undefined;
  return false;
}

function phaseOf(state: ConsoleState, sid: string | undefined, listed: boolean | undefined): ThreadPhase {
  if (sid === undefined) return "ready";
  return threadPhase(sessionView(state.view, sid), state.streams[sid], listed);
}

/** `listedIn` for the session on screen. When its stream ended without a
 * snapshot the list is read again: the answer tells a session that is gone
 * from a sign-in that ended (a 401 there ends it for the whole app). */
function useListed(state: ConsoleState, sid: string | undefined, list: SessionListHook): boolean | undefined {
  const listed = listedIn(list, sid);
  const phase = phaseOf(state, sid, listed);
  const ended = phase === "failed" || phase === "missing";
  const refresh = list.refresh;
  useEffect(() => {
    if (ended) refresh();
  }, [ended, sid, refresh]);
  return listed;
}

function performAction(
  action: AppAction,
  navigate: (route: Route) => void,
  send: (command: Command) => void,
  close?: () => void,
): void {
  if (action.kind === "navigate") navigate(action.route);
  else if (action.kind === "send") send(action.command);
  else if (action.kind === "close") close?.();
}

/** The Activity panel's state and the ways it opens and closes. */
interface Panel {
  open: boolean;
  /** The layout is narrow: the panel takes the conversation's place. */
  narrow: boolean;
  /** The Activity button: it gets the focus back when the panel closes. */
  button: RefObject<HTMLButtonElement | null>;
  /** The Activity button was pressed. */
  toggle: () => void;
  /** Close, and leave a Task route for its session. */
  close: () => void;
  /** The user asked for `next` (also when it is the route already shown). */
  arrive: (next: Route) => void;
  /** True once after the user opened the panel: it then takes the focus. */
  takeFocus: () => boolean;
}

function isNarrow(env: AppEnv): boolean {
  return env.narrow?.() ?? false;
}

/** Is the layout narrow, followed through a resize or a rotation. */
function useNarrow(env: AppEnv): boolean {
  const [narrow, setNarrow] = useState(() => isNarrow(env));
  useEffect(() => {
    setNarrow(isNarrow(env));
    return env.onNarrowChange?.(() => setNarrow(isNarrow(env)));
  }, [env]);
  return narrow;
}

function usePanel(env: AppEnv, route: Route, navigate: (route: Route) => void): Panel {
  const [open, setOpen] = useState(route.page === "task");
  const narrow = useNarrow(env);
  const button = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(open);
  const opened = useRef(false);
  useEffect(() => {
    setOpen((current) => panelAfter(current, route, isNarrow(env)));
  }, [route, env]);
  useEffect(() => {
    if (wasOpen.current && !open) button.current?.focus();
    wasOpen.current = open;
  }, [open]);
  const close = useCallback(() => {
    setOpen(false);
    if (route.page === "task") navigate({ page: "session", sid: route.sid });
  }, [route, navigate]);
  const toggle = () => {
    if (open) return close();
    opened.current = true;
    setOpen(true);
  };
  const arrive = (next: Route) => setOpen((current) => panelAfter(current, next, isNarrow(env)));
  const takeFocus = useCallback(() => {
    const take = opened.current;
    opened.current = false;
    return take;
  }, []);
  return { open, narrow, button, toggle, close, arrive, takeFocus };
}

/** The hidden element the columns are measured on: it carries the font of
 * the rows (app.css `.r4-app-probe`). */
function CellProbe({ probe }: { probe: RefObject<HTMLSpanElement | null> }): ReactElement {
  return (
    <span className="r4-app-probe" aria-hidden="true" ref={probe}>
      {PROBE_TEXT}
    </span>
  );
}

/** The box the rows of a Thread are laid out in: the Thread's scroller. */
const THREAD_BOX = ".r4-app-thread";
/** The box a Task tree row is laid out in: the filter line has the row's
 * padding (console.css). */
const TREE_BOX = ".r4-tasks-filter";

/** What a click on a Thread row does (lib/activate.ts), and whether it
 * does anything: a row that opens nothing is not drawn as a button. */
function useRowActions(
  view: SessionView | undefined,
  sid: string,
  expand: (act: NonNullable<ReturnType<typeof activation>>) => void,
  navigate: (route: Route) => void,
): { onActivate: (id: string) => void; canActivate: (id: string) => boolean } {
  const canActivate = useCallback((id: string) => activation(view, id) !== undefined, [view]);
  const onActivate = useCallback(
    (id: string) => {
      const act = activation(view, id);
      if (act === undefined) return;
      if (act.kind === "task") navigate({ page: "task", sid, taskId: act.taskId });
      else expand(act);
    },
    [view, sid, expand, navigate],
  );
  return { onActivate, canActivate };
}

function WorkspaceCentre({ route, kept, children }: { route: Route; kept: ReactNode; children: ReactNode }): ReactElement {
  if (route.page === "workflows" || route.page === "workflow") {
    return (
      <div className="r4-app-centre" id={MAIN_ID}>
        {kept}
        {children}
      </div>
    );
  }
  return (
    <main className="r4-app-centre" id={MAIN_ID}>
      {kept}
      {children}
    </main>
  );
}

interface WorkspaceContentProps extends Omit<ConversationProps, "sid"> {
  route: Route;
  env: AppEnv;
  session: AuthSession;
  sid?: string;
  narrow: boolean;
  onNew: (draft?: string) => void;
  creating: boolean;
  createFailure?: CreateFailure;
}

interface WorkflowsContentProps {
  route: Extract<Route, { page: "workflows" | "workflow" }>;
  env: AppEnv;
  session: AuthSession;
  navigate: (route: Route) => void;
}

/** The Workflows page; a finished run links to its outputs on Media review
 * (a real address, opened without a reload). */
function WorkflowsContent({ route, env, session, navigate }: WorkflowsContentProps): ReactElement {
  const outputsLink = useCallback(
    (executionId: string) => {
      const target: Route = { page: "media", executionId };
      return { href: routePath(target, env.base), open: () => navigate(target) };
    },
    [env.base, navigate],
  );
  const executionId = route.page === "workflow" ? route.executionId : undefined;
  return <WorkflowWorkbenchPage env={env} session={session} executionId={executionId} outputsLink={outputsLink} />;
}

/** Arriving at a run's outputs from the run (a link far down the Workflows
 * page): the new page starts at its top and its content has the focus, as
 * after a load. Not on the first render: a deep link leaves the focus alone. */
function useOutputsArrival(route: Route): void {
  const executionId = route.page === "media" ? route.executionId : undefined;
  const first = useRef(true);
  useEffect(() => {
    const arrived = !first.current && executionId !== undefined;
    first.current = false;
    if (!arrived) return;
    focusMain();
    document.getElementById(MAIN_ID)?.scrollIntoView?.({ block: "start" });
  }, [executionId]);
}

function WorkspaceContent(props: WorkspaceContentProps): ReactElement {
  if (props.route.page === "media") {
    return <MediaPage env={props.env} session={props.session} executionId={props.route.executionId} />;
  }
  if (props.route.page === "models") return <ModelServicesPage env={props.env} session={props.session} />;
  if (props.route.page === "workflows" || props.route.page === "workflow") {
    return <WorkflowsContent route={props.route} env={props.env} session={props.session} navigate={props.navigate} />;
  }
  if (props.sid === undefined) {
    return (
      <Home
        route={props.route}
        narrow={props.narrow}
        onNew={props.onNew}
        creating={props.creating}
        failure={props.createFailure}
        onSignIn={props.failures.signIn}
      />
    );
  }
  return (
    <Conversation
      state={props.state}
      sid={props.sid}
      now={props.now}
      send={props.send}
      navigate={props.navigate}
      panel={props.panel}
      failures={props.failures}
      shell={props.shell}
    />
  );
}

interface CreateHook {
  /** `draft`: the words the new conversation's message box starts with
   * (an example request of the home page); they are not sent. */
  run: (place: CreatePlace, draft?: string) => void;
  /** The server is being asked: New chat says so and does not ask twice. */
  busy: boolean;
  failure?: PlacedCreateFailure;
}

/** New chat: create on the server, open it, start its venue. One request
 * at a time: a press while the server is asked does nothing (the keys
 * typed meanwhile are kept, `arrivals`). A failure is kept with the place
 * New chat was pressed in. */
function useCreate(
  request: Outbox["request"],
  send: (command: Command) => void,
  arrivals: Pick<Arrivals, "asked" | "created" | "failed">,
  refresh: () => void,
): CreateHook {
  const [failure, setFailure] = useState<PlacedCreateFailure | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const creating = useRef(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const { asked, created, failed } = arrivals;
  const run = useCallback((place: CreatePlace, draft?: string) => {
    if (creating.current) return;
    creating.current = true;
    setBusy(true);
    asked(draft);
    void request({ kind: "session.create" }).then((result) => {
      creating.current = false;
      if (!active.current) return;
      setBusy(false);
      const outcome = createOutcome(result);
      if (!outcome.ok) {
        failed();
        setFailure({ ...createFailure(result, outcome.error), place });
        return;
      }
      setFailure(undefined);
      created(outcome.route);
      send(outcome.start);
      refresh();
    });
  }, [request, send, asked, created, failed, refresh]);
  return { run, busy, failure };
}

/** Why Archive was not done: the server's words, and its HTTP status when
 * it answered. */
interface ArchiveRefusal {
  detail: string;
  status?: number;
}

/** The next step after an Archive that was not done, by the server's
 * status. "Try Archive again" only where trying again can work: no answer
 * (the network) or a failure of the server (5xx, but 501). */
function archiveNextStep(status: number | undefined): string {
  if (status === 401) return "Sign in again, then use Archive.";
  if (status === 405 || status === 501) return "This server cannot archive conversations yet.";
  if (status === 404) return "This server cannot archive conversations yet, or it no longer has this one.";
  if (status !== undefined && status < 500) return "The server refused it.";
  return "Try Archive again.";
}

/** Archive was not done: one sentence with the next step that exists,
 * the server's words after it. */
function archiveFailure(title: string, refusal: ArchiveRefusal): string {
  return `“${title}” was not archived and is still in the list. ${archiveNextStep(refusal.status)} (${refusal.detail})`;
}

/** The body of an answer the server accepted, when it is an object: the
 * place of its explicit acknowledgement (`archived: true`). */
function archiveData(result: CommandResult): { archived?: unknown } | undefined {
  if (!result.ok || typeof result.data !== "object" || result.data === null) return undefined;
  return result.data as { archived?: unknown };
}

/** Why there is no acknowledgement. */
function archiveRefusal(result: CommandResult): ArchiveRefusal {
  return result.ok ? { detail: "the server did not confirm it" } : { detail: result.error, status: result.status };
}

function withoutSid(current: ReadonlySet<string>, sid: string): ReadonlySet<string> {
  const next = new Set(current);
  next.delete(sid);
  return next;
}

interface ArchiveDeps {
  store: ConsoleStore;
  /** What the answer tells about the sign-in (outbox.ts). */
  learn: Outbox["learn"];
  navigate: (route: Route) => void;
  refresh: () => void;
  route: { current: Route };
  /** The title the Sidebar shows for a conversation. */
  titleOf: (sid: string) => string;
}

interface ArchiveHook {
  /** Archive `sid` (the Sidebar asked first). */
  run: (sid: string) => void;
  pending: (sid: string) => boolean;
  /** Archived on this page: sid → title. */
  archived: ReadonlyMap<string, string>;
  error?: string;
  /** 'Archived "…"', until dismissed. */
  notice?: string;
  dismiss: () => void;
}

/** Archive only after the command's explicit acknowledgement. The Console is
 * keyed by user and project, so this hook's cleanup also rejects stale work.
 * There is no route that restores an archived conversation
 * (contracts/web/v1 has `session.archive` only), so no Undo is offered. */
function useArchive({ store, learn, navigate, refresh, route, titleOf }: ArchiveDeps): ArchiveHook {
  const [archived, setArchived] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [, setPending] = useState<ReadonlySet<string>>(() => new Set());
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const active = useRef(true);
  const pending = useRef(new Set<string>());
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      pending.current.clear();
    };
  }, []);
  const settle = useCallback((sid: string, title: string, result: CommandResult) => {
    if (!active.current) return;
    pending.current.delete(sid);
    setPending((current) => withoutSid(current, sid));
    const data = archiveData(result);
    // The explicit acknowledgement comes before every effect of success.
    if (data?.archived !== true) {
      setError(archiveFailure(title, archiveRefusal(result)));
      return;
    }
    setError(undefined);
    setArchived((current) => new Map(current).set(sid, title));
    setNotice(`Archived “${title}”. It is under Archived at the end of this list.`);
    refresh();
    if (routeSid(route.current) === sid) navigate({ page: "home" });
  }, [navigate, refresh, route]);
  const run = useCallback((sid: string) => {
    if (pending.current.has(sid)) return;
    const title = titleOf(sid);
    pending.current.add(sid);
    setPending((current) => new Set(current).add(sid));
    setError(undefined);
    void store.send({ kind: "session.archive", sid }).then(
      (result) => {
        learn({ kind: "session.archive", sid }, result);
        settle(sid, title, result);
      },
      (thrown: unknown) => settle(sid, title, { ok: false, error: thrown instanceof Error ? thrown.message : String(thrown) }),
    );
  }, [store, learn, titleOf, settle]);
  const dismiss = useCallback(() => setNotice(undefined), []);
  return { run, pending: useCallback((sid: string) => pending.current.has(sid), []), archived, error, notice, dismiss };
}

/** New chat did not go through: one sentence, the server's words as a
 * detail. The New chat button above it is the retry. */
function CreateAlert({ failure, onSignIn }: { failure?: CreateFailure; onSignIn: () => void }): ReactElement | null {
  if (failure === undefined) return null;
  return (
    <div className="r4-app-alert r4-app-home-alert" role="alert" data-next={failure.next}>
      <p className="r4-app-alert-text">{failure.sentence}</p>
      {failure.next === "signin" ? (
        <div className="r4-app-alert-actions">
          <button type="button" className="r4-app-alert-signin" onClick={onSignIn}>
            Sign in
          </button>
        </div>
      ) : null}
      <details className="r4-app-alert-detail">
        <summary>Details</summary>
        {failure.detail}
      </details>
    </div>
  );
}

/** New chat while the server is asked for the session. */
const NEW_CHAT_BUSY = "Starting a conversation…";

/** What the app is for, in one sentence (UX review 2026-12-30,
 * web-next-rubric-24, web-next-persona-15). */
const PURPOSE =
  "R4 is an assistant for research work. Ask it about your code, your data or your runs on the cluster: it answers here, and it asks you before it runs a command or changes a file.";

/** Requests a first conversation can start with. Pressing one starts a
 * conversation with these words in the message box; nothing is sent
 * until the user sends it. */
export const EXAMPLE_REQUESTS: readonly string[] = [
  "What can you do for me here, and which tools can you use?",
  "Help me write a job script that runs my Python program on one GPU node.",
  "Show me how to read a CSV file and plot two of its columns.",
];

interface HomeProps {
  route: Route;
  /** The list of conversations is behind Menu, not beside this page. */
  narrow: boolean;
  /** Start a conversation; `draft` goes into its message box, unsent. */
  onNew: (draft?: string) => void;
  creating: boolean;
  failure?: CreateFailure;
  onSignIn: () => void;
}

/** Where the earlier conversations and New conversation are: said for the
 * layout on screen, never "on the left" when nothing is there. */
function HomeWay({ narrow, creating, onNew }: Pick<HomeProps, "narrow" | "creating" | "onNew">): ReactElement {
  if (!narrow) {
    return <p className="r4-app-home-way">Or use New conversation at the top of the list, where your earlier conversations are too.</p>;
  }
  return (
    <>
      <button type="button" className="r4-app-new" aria-busy={creating} onClick={() => onNew()}>
        {creating ? NEW_CHAT_BUSY : "New conversation"}
      </button>
      <p className="r4-app-home-way">Your earlier conversations are under Menu.</p>
    </>
  );
}

/** The first screen: what R4 is for and one first action. Where the list
 * with its New conversation button is beside it, this page does not show
 * a second one. */
function Home(props: HomeProps): ReactElement {
  const { route } = props;
  return (
    <section className="r4-app-home" aria-label="Start">
      {route.page === "missing" ? <p role="alert">No page at {route.path}</p> : null}
      <h1 className="r4-app-home-title">What do you want to work on?</h1>
      <p className="r4-app-home-purpose">{PURPOSE}</p>
      <p className="r4-app-home-examples-title" id="r4-app-home-examples">
        Start with an example. It is put into the message box for you to change; nothing is sent yet.
      </p>
      <ul className="r4-app-home-examples" aria-labelledby="r4-app-home-examples">
        {EXAMPLE_REQUESTS.map((request) => (
          <li key={request}>
            <button type="button" className="r4-app-example" aria-disabled={props.creating} onClick={() => props.onNew(request)}>
              {request}
            </button>
          </li>
        ))}
      </ul>
      <HomeWay narrow={props.narrow} creating={props.creating} onNew={props.onNew} />
      <CreateAlert failure={props.failure} onSignIn={props.onSignIn} />
    </section>
  );
}

interface ConversationProps {
  state: ConsoleState;
  sid: string;
  now: number;
  send: (command: Command) => Promise<CommandResult>;
  navigate: (route: Route) => void;
  panel: Panel;
  failures: Failures;
  shell: Shell;
}

/** A failed send puts its message back into the composer, once per notice
 * and only when the composer is empty (what the user typed since is not
 * overwritten: the notice then keeps the message and offers Put back). */
function useRestore(
  sid: string,
  notices: readonly SendNotice[],
  composer: ComposerState,
  setComposer: (state: ComposerState) => void,
  restored: Outbox["restored"],
): void {
  // Per session: a session the user comes back to offers its unsent
  // messages to its (then empty) composer again.
  const seen = useRef({ sid, id: 0 });
  useEffect(() => {
    if (seen.current.sid !== sid) seen.current = { sid, id: 0 };
    const { notice, latest } = restorable(notices, seen.current.id);
    seen.current.id = latest;
    if (notice?.text === undefined || composer.text.trim() !== "") return;
    setComposer(putBack(composer, notice.text));
    restored(notice.id);
  }, [sid, notices, composer, setComposer, restored]);
}

/** Tells the mount whether the composer holds text (Sign in then keeps
 * this page); nothing is held once the conversation is left. */
function useTyped(composer: ComposerState, onTyped: (typed: boolean) => void): void {
  const typed = composer.text.trim() !== "";
  useEffect(() => onTyped(typed), [typed, onTyped]);
  useEffect(() => () => onTyped(false), [onTyped]);
}

interface ConversationAlerts {
  notices: SendNotice[];
  retry: (notice: SendNotice) => void;
  back: (notice: SendNotice) => void;
  dismiss: (notice: SendNotice) => void;
}

/** The conversation's notices and what their controls do. Each control
 * takes itself away, so each gives the focus to the message box. */
function useConversationNotices(
  props: ConversationProps,
  composer: ComposerState,
  setComposer: (state: ComposerState) => void,
  after: { follow: () => void; focus: () => void },
): ConversationAlerts {
  const { outbox } = props.failures;
  const notices = useMemo(() => noticesFor(outbox.notices, "conversation", props.sid), [outbox.notices, props.sid]);
  useRestore(props.sid, notices, composer, setComposer, outbox.restored);
  const retry = (failed: SendNotice) => {
    setComposer(beforeRetry(composer, failed));
    outbox.dismiss(failed.id);
    after.follow();
    after.focus();
    void props.send(failed.command);
  };
  const back = (failed: SendNotice) => {
    if (failed.text === undefined) return;
    setComposer(putBack(composer, failed.text));
    outbox.restored(failed.id);
    after.focus();
  };
  const dismiss = (failed: SendNotice) => {
    outbox.dismiss(failed.id);
    after.focus();
  };
  return { notices, retry, back, dismiss };
}

/** "Send the message again" under a failed turn: one click, one message.
 * The turn stays `pending` until its answer starts (the row then goes) or
 * the send fails (the notice then has Retry). */
function useTurnResend(
  sid: string,
  send: (command: Command) => Promise<CommandResult>,
  current: TurnRetry | undefined,
): { pending: boolean; resend: (retry: TurnRetry) => void } {
  const asked = useRef<string | undefined>(undefined);
  const [pending, setPending] = useState<string | undefined>(undefined);
  const resend = (retry: TurnRetry) => {
    const key = `${sid}\u0000${retry.turnId}`;
    if (asked.current === key) return;
    asked.current = key;
    setPending(key);
    void send({ kind: "turn.send", sid, text: retry.text }).then((result) => {
      if (result.ok || asked.current !== key) return;
      asked.current = undefined;
      setPending(undefined);
    });
  };
  return { pending: current !== undefined && pending === `${sid}\u0000${current.turnId}`, resend };
}

function Conversation(props: ConversationProps): ReactElement {
  const { state, sid, now, send, navigate, failures } = props;
  const ref = useRef<HTMLDivElement>(null);
  const probe = useRef<HTMLSpanElement>(null);
  const width = useColumns(ref, probe, THREAD_BOX);
  const [expand, applyExpand] = useExpand(sid);
  const view = sessionView(state.view, sid);
  const rows = useRowActions(view, sid, applyExpand, navigate);
  const parts = threadParts(view, sid, { width, now, expand, stream: state.streams[sid], listed: failures.listed });
  // A message of the user's makes the Thread follow its end again: when
  // they send it, when they queue it behind a running turn, and when the
  // queue sends it later.
  const [sent, setSent] = useState(0);
  const follow = useCallback(() => setSent((count) => count + 1), []);
  const sendQueued = useCallback(
    (command: Command) => {
      follow();
      return send(command);
    },
    [follow, send],
  );
  const [composer, setComposer] = useComposer(sid, parts.running, sendQueued);
  const focus = useCallback(() => ref.current?.querySelector<HTMLElement>(COMPOSER_INPUT)?.focus(), []);
  const alerts = useConversationNotices(props, composer, setComposer, { follow, focus });
  useTyped(composer, failures.onTyped);
  const turn = useTurnResend(sid, sendQueued, parts.retry);
  const titles = useTaskTitles(state, sid);
  const { arrival, byKeys, typed } = props.shell.arrivals;
  const handled = useArrivalFocus(arrival, parts.phase === "ready", parts.ask !== undefined, ref, byKeys);
  // What was typed since the user asked for this conversation (or for a
  // new chat that could not be started): it is put into the box, once,
  // when the box is there or will not come.
  useTypedAhead(
    typed,
    arrival.key,
    () => handled.current === arrival.key || parts.phase !== "loading",
    (text) => setComposer((current) => composerInput(current, current.text + text)),
  );
  // Stop goes away when the turn ends: the focus it had goes to the
  // message box, not to the page (web-next-rubric-36).
  const stop = () => {
    void send({ kind: "turn.stop", sid });
    if (mayFocusBox(byKeys.current)) focus();
  };
  const commands = useCommands(sid, composer, props.shell, send, parts.running ? stop : undefined);
  const write = (text: string) => setComposer(composerInput(composer, text));
  const menu = useCommandMenu(composer.text, commands.run, write);
  const pick = (name: string) => {
    write("");
    commands.run(name);
  };
  const onComposer = (effect: ComposerEffect) => {
    if (commands.onEffect(effect)) return;
    if (effect.kind !== "stop") follow();
    performAction(composerAction(effect, sid), navigate, send);
  };
  const resend = (retry: TurnRetry) => {
    turn.resend(retry);
    focus();
  };
  return (
    <div className="r4-app-conversation" ref={ref}>
      <CellProbe probe={probe} />
      <ThreadPane
        sid={sid}
        parts={parts}
        label="Conversation"
        taskTitles={titles}
        onActivate={rows.onActivate}
        canActivate={rows.canActivate}
        followEpoch={sent}
        onNavigate={navigate}
        onStop={stop}
        send={send}
        onReload={() => failures.outbox.reload(sid)}
        onLoaded={focus}
        onRetryTurn={resend}
        retryPending={turn.pending}
      />
      {parts.phase === "missing" ? null : (
        <div className="r4-app-composer">
          {alerts.notices.map((notice) => (
            <SendAlert
              key={notice.id}
              notice={notice}
              onRetry={alerts.retry}
              onSignIn={failures.signIn}
              onDismiss={alerts.dismiss}
              onPutBack={alerts.back}
            />
          ))}
          <Chips state={state} sid={sid} panel={props.panel} ready={parts.phase === "ready"} onKeys={props.shell.showKeys} />
          <CommandMenu menu={menu} onRun={pick} />
          <div className="r4-app-composer-box" onKeyDownCapture={menu.onKey}>
            <Composer
              state={composer}
              onState={setComposer}
              onEffect={onComposer}
              running={parts.running}
              disabled={parts.phase !== "ready"}
              commands={COMMAND_NAMES}
              notice={menu.marked >= 0 ? menu.hint : (commands.notice ?? menu.hint)}
              pageEscape
            />
          </div>
        </div>
      )}
    </div>
  );
}

/** A line the message box says about a command, shown while the box of
 * that conversation still holds the text it was said for. */
interface CommandNotice {
  /** `noticeKey(sid, text)`. */
  key: string;
  line: string;
}

function noticeKey(sid: string | undefined, text: string): string {
  return `${sid ?? ""}\u0000${text}`;
}

interface CommandsHook {
  /** The line to show now, or undefined. */
  notice: string | undefined;
  /** Run the command `name` (the box is empty by then). */
  run: (name: string) => void;
  /** True when `effect` was a command's and is dealt with. */
  onEffect: (effect: ComposerEffect) => boolean;
}

/** The commands of the message box (lib/commands.ts): `/stop` and the venue
 * lifecycle are the conversation's (`stop`: undefined when no answer is
 * being written), the rest are the shell's. None is sent to the model. */
function useCommands(
  sid: string | undefined,
  composer: ComposerState,
  shell: Shell,
  send: (command: Command) => Promise<CommandResult>,
  stop: (() => void) | undefined,
): CommandsHook {
  const [said, setSaid] = useState<CommandNotice | undefined>(undefined);
  const here = noticeKey(sid, composer.text);
  // Said once: gone for good when the text changes or the conversation does.
  useEffect(() => setSaid((current) => (current?.key === here ? current : undefined)), [here]);
  const run = (name: string) => {
    const lifecycle = venueLifecycleCommand(name, sid);
    const noSession = venueLifecycleNotice(name, sid);
    const line = name === "stop" && stop === undefined ? NOTHING_TO_STOP : noSession;
    setSaid(line === undefined ? undefined : { key: noticeKey(sid, ""), line });
    if (name === "stop") stop?.();
    else if (lifecycle !== undefined) void send(lifecycle);
    else if (noSession !== undefined) return;
    else if (Object.hasOwn(shell.run, name)) shell.run[name]?.();
  };
  const onEffect = (effect: ComposerEffect): boolean => {
    if (effect.kind === "command") run(effect.name);
    else if (effect.kind === "no-command") setSaid({ key: here, line: noCommandText(effect.typed) });
    else return false;
    return true;
  };
  return { notice: said?.key === here ? said.line : undefined, run, onEffect };
}

/** The session's model and mode, once the session is on screen: a session
 * that is loading or could not load has neither to show. They are facts,
 * not controls (this app has no model picker), so they are drawn as
 * labelled text, not as the pill of a button (web-next-rubric-37). */
function SessionChips(props: { state: ConsoleState; sid: string; ready: boolean }): ReactElement | null {
  const session = sessionView(props.state.view, props.sid)?.session;
  if (!props.ready || session === undefined) return null;
  return (
    <>
      <span className="r4-app-fact" data-fact="model">
        <span className="r4-app-fact-label">Model: </span>
        {session.model || "not reported"}
      </span>
      <span className="r4-app-fact" data-fact="mode">
        <span className="r4-app-fact-label">Mode: </span>
        {session.mode}
      </span>
    </>
  );
}

function Chips(props: { state: ConsoleState; sid: string; panel: Panel; ready: boolean; onKeys: () => void }): ReactElement {
  return (
    <div className="r4-app-chips">
      <SessionChips state={props.state} sid={props.sid} ready={props.ready} />
      <button
        type="button"
        className="r4-app-chip r4-app-activity"
        aria-pressed={props.panel.open}
        ref={props.panel.button}
        onClick={props.panel.toggle}
      >
        Activity
      </button>
      <button type="button" className="r4-app-chip r4-app-keys-open" aria-haspopup="dialog" onClick={props.onKeys}>
        Keys
      </button>
    </div>
  );
}

function useTaskTitles(state: ConsoleState, sid: string): Record<string, string> {
  const view = sessionView(state.view, sid);
  return useMemo(() => Object.fromEntries((view ? tasksOf(view) : []).map((task) => [task.id, task.title])), [view]);
}

interface ActivityProps {
  state: ConsoleState;
  sid: string;
  route: Route;
  now: number;
  send: (command: Command) => void;
  perform: (action: AppAction) => void;
  navigate: (route: Route) => void;
  panel: Panel;
  failures: Failures;
}

/** The notices of commands sent from the panel (a Task's Stop, an answer
 * given in the tree or in a Task's Thread). Retry and Dismiss take the
 * notice away: `after` then gives the focus to a control that stays. */
function PanelAlert(props: { sid: string; send: (command: Command) => void; failures: Failures; after: () => void }): ReactElement {
  const { outbox, signIn } = props.failures;
  const dismiss = (failed: SendNotice) => {
    outbox.dismiss(failed.id);
    props.after();
  };
  const retry = (failed: SendNotice) => {
    dismiss(failed);
    props.send(failed.command);
  };
  return (
    <>
      {noticesFor(outbox.notices, "panel", props.sid).map((notice) => (
        <SendAlert key={notice.id} notice={notice} onRetry={retry} onSignIn={signIn} onDismiss={dismiss} />
      ))}
    </>
  );
}

/** The Stop of a Task's Thread goes away once the server said it cannot
 * stop one Task: the focus it had goes to `target`, not to the page. */
function useFocusAfterStop(taskStop: boolean, target: RefObject<HTMLElement | null>): void {
  const offered = useRef(taskStop);
  useEffect(() => {
    const gone = offered.current && !taskStop;
    offered.current = taskStop;
    if (gone && document.activeElement === document.body) target.current?.focus();
  }, [taskStop, target]);
}

function isTextField(target: EventTarget): boolean {
  return target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement;
}

/** Escape anywhere in the panel closes it, unless a child used the key
 * (the tree clears its filter with it) or the user is typing in a field
 * (a note on an Ask card is not thrown away by a stray Escape). */
function closeOnEscape(event: KeyboardEvent<HTMLElement>, close: () => void): void {
  if (event.key !== "Escape" || event.defaultPrevented || isTextField(event.target)) return;
  event.preventDefault();
  close();
}

function noControl(): boolean {
  return false;
}

/** Escape while no control has the focus (the page itself has it) closes
 * the layer on top: the drawer when it is open, else the Activity panel
 * when it takes the conversation's place (`panel`: open and narrow). The
 * panel under an open drawer is left alone. An open drawer also takes the
 * Escape on a control of the bar that holds its button (lib/drawer.ts). */
function usePageEscape(drawer: boolean, closeDrawer: () => void, panel: boolean, closePanel: () => void): void {
  useEscapeOnPage(drawer || panel, drawer ? closeDrawer : closePanel, drawer ? isDrawerKey : noControl);
}

/** Escape on the page itself, or on a control that `also` names, calls
 * `close`. Keys inside the panel are `closeOnEscape`'s, keys inside the
 * drawer are the Sidebar's; keys on any other control are that control's. */
function useEscapeOnPage(active: boolean, close: () => void, also: (target: EventTarget | null) => boolean): void {
  useEffect(() => {
    if (!active) return undefined;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || modalOpen()) return;
      const target = event.target;
      const onPage = target === document.body || target === document.documentElement || target === document;
      if (!onPage && !also(target)) return;
      event.preventDefault();
      close();
    };
    // In the capture phase: this Escape is used here, before the composer
    // counts an Escape on the page towards Esc Esc (console-ui Composer).
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [active, close, also]);
}

function Activity(props: ActivityProps): ReactElement {
  const { state, sid, route, now, panel } = props;
  const ref = useRef<HTMLElement>(null);
  const probe = useRef<HTMLSpanElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const width = useColumns(ref, probe, TREE_BOX);
  const [list, setList] = useState(initialTaskList);
  const taskId = route.page === "task" ? route.taskId : undefined;
  const takeFocus = panel.takeFocus;
  useEffect(() => {
    if (takeFocus()) closeButton.current?.focus();
  }, [takeFocus]);
  const focusClose = useCallback(() => closeButton.current?.focus(), []);
  useFocusAfterStop(props.failures.outbox.taskStop, closeButton);
  return (
    <aside className="r4-app-panel" aria-label="Activity" ref={ref} onKeyDown={(event) => closeOnEscape(event, panel.close)}>
      <CellProbe probe={probe} />
      <header className="r4-app-panel-head">
        <h2 className="r4-app-panel-title">Activity</h2>
        <button type="button" className="r4-app-panel-close" ref={closeButton} onClick={panel.close}>
          {panel.narrow ? "Back to conversation" : "Close activity"}
        </button>
      </header>
      <PanelAlert sid={sid} send={props.send} failures={props.failures} after={focusClose} />
      <TaskTree
        state={state.view}
        width={width}
        now={now}
        focusSid={sid}
        list={list}
        onList={setList}
        onEffect={(effect) => props.perform(taskAction(effect, state))}
      />
      {taskId === undefined ? null : <TaskThread {...props} taskId={taskId} onLoaded={focusClose} />}
    </aside>
  );
}

function TaskThread(props: ActivityProps & { taskId: string; onLoaded: () => void }): ReactElement {
  const { state, sid, taskId, now, send, navigate, failures } = props;
  const ref = useRef<HTMLDivElement>(null);
  const probe = useRef<HTMLSpanElement>(null);
  const width = useColumns(ref, probe, THREAD_BOX);
  const [expand, applyExpand] = useExpand(sid);
  const view = sessionView(state.view, sid);
  const rows = useRowActions(view, sid, applyExpand, navigate);
  const parts = threadParts(view, sid, { taskId, width, now, expand, stream: state.streams[sid], listed: failures.listed });
  // A stop of one Task the server answered 501 for is not offered again.
  const stop = failures.outbox.taskStop ? () => send({ kind: "task.verb", sid, taskId, verb: "stop" }) : undefined;
  const titles = useTaskTitles(state, sid);
  return (
    <div className="r4-app-task" ref={ref}>
      <CellProbe probe={probe} />
      <ThreadPane
        sid={sid}
        taskId={taskId}
        parts={parts}
        label="Task thread"
        taskTitles={titles}
        onActivate={rows.onActivate}
        canActivate={rows.canActivate}
        onNavigate={navigate}
        onStop={stop}
        send={send}
        onReload={() => failures.outbox.reload(sid)}
        onLoaded={props.onLoaded}
      />
    </div>
  );
}
