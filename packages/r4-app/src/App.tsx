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
 *     <aside class="r4-app-panel">   Activity (when open)
 */

import { type ReactElement, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { AccountBar } from "./components/AccountBar";
import { Sidebar } from "./components/Sidebar";
import { ThreadPane } from "./components/ThreadPane";
import type { AppEnv } from "./env";
import { ModelServicesPage } from "./models/ModelServicesPage";
import { WorkflowWorkbenchPage } from "./workflows/WorkflowWorkbenchPage";
import { useAuth, useColumns, useComposer, useExpand, useNow, useRoute, useScopedEnv, useSessionList, useStore } from "./hooks";
import { composerAction, createOutcome, documentTitle, taskAction } from "./lib/effects";
import { sessionIdentity } from "./lib/auth";
import { routeSid } from "./lib/route";
import { sidebarGroups } from "./lib/sidebar";
import { threadParts } from "./lib/thread";
import type { AppAction, AuthSession, Route } from "./types";
import { AUTH_LOGIN_PATH } from "./types";
import {
  type Command,
  type ConsoleState,
  type ConsoleStore,
  Composer,
  TaskTree,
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
  if (status.kind === "signed-in") {
    return (
      <Console
        key={sessionIdentity(status.session)}
        env={env}
        session={status.session}
        onSignOut={signOut}
        onProject={selectProject}
      />
    );
  }
  return <Gate env={env} status={status.kind} message={status.kind === "error" ? status.message : undefined} />;
}

function Gate(props: {
  env: AppEnv;
  status: "loading" | "signing-out" | "signed-out" | "error";
  message?: string;
}): ReactElement {
  const signIn = () => props.env.assign(AUTH_LOGIN_PATH);
  const pending = props.status === "loading" || props.status === "signing-out";
  return (
    <main className="r4-app-gate" data-status={props.status}>
      <h1>R4 Workspace</h1>
      {props.status === "loading" ? <p>Loading…</p> : null}
      {props.status === "signing-out" ? <p role="status">Signing out…</p> : null}
      {props.status === "error" ? <p role="alert">{props.message}</p> : null}
      {pending ? null : (
        <button type="button" className="r4-app-signin" onClick={signIn}>
          Sign in
        </button>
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
  const sid = routeSid(route);
  const state = useConsoleState(store, sid);
  const list = useSessionList(env, session);
  const now = useNow(env);
  const [filter, setFilter] = useState("");
  const [drawer, setDrawer] = useState(false);
  const [panel, setPanel] = useState(route.page === "task");
  const send = useCallback((command: Command) => void store.send(command), [store]);
  const perform = useCallback((action: AppAction) => performAction(action, navigate, send), [navigate, send]);
  const create = useCreate(store, navigate, list.refresh);
  useEffect(() => {
    env.setTitle(documentTitle(state, route));
  }, [env, state, route]);
  useEffect(() => {
    if (route.page === "task") setPanel(true);
  }, [route]);
  const groups = sidebarGroups(state.view, list.sessions, { currentSid: sid, filter });
  const go = (next: Route) => {
    setDrawer(false);
    navigate(next);
  };
  const open = (next: string) => go({ page: "session", sid: next });
  const newChat = () => {
    setDrawer(false);
    create.run();
  };
  return (
    <div className="r4-app" data-drawer={drawer ? "open" : "closed"} data-panel={panel && sid ? "open" : "closed"}>
      <AccountBar
        session={session}
        now={now}
        drawerOpen={drawer}
        onMenu={() => setDrawer(!drawer)}
        onLogout={onSignOut}
        onProject={onProject}
      />
      <Sidebar
        groups={groups}
        filter={filter}
        route={route}
        onFilter={setFilter}
        onOpen={open}
        onNavigate={go}
        onNew={newChat}
        open={drawer}
        onClose={() => setDrawer(false)}
        error={list.error ?? create.error}
      />
      <WorkspaceCentre route={route}>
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
          onPanel={setPanel}
          onNew={create.run}
        />
      </WorkspaceCentre>
      {panel && sid !== undefined ? <Activity state={state} sid={sid} route={route} now={now} send={send} perform={perform} navigate={navigate} /> : null}
    </div>
  );
}

function performAction(action: AppAction, navigate: (route: Route) => void, send: (command: Command) => void): void {
  if (action.kind === "navigate") navigate(action.route);
  else if (action.kind === "send") send(action.command);
}

function WorkspaceCentre({ route, children }: { route: Route; children: ReactNode }): ReactElement {
  if (route.page === "workflows" || route.page === "workflow") return <div className="r4-app-centre">{children}</div>;
  return <main className="r4-app-centre">{children}</main>;
}

interface WorkspaceContentProps extends Omit<ConversationProps, "sid"> {
  route: Route;
  env: AppEnv;
  session: AuthSession;
  sid?: string;
  onNew: () => void;
}

function WorkspaceContent(props: WorkspaceContentProps): ReactElement {
  if (props.route.page === "models") return <ModelServicesPage env={props.env} session={props.session} />;
  if (props.route.page === "workflows") return <WorkflowWorkbenchPage env={props.env} session={props.session} />;
  if (props.route.page === "workflow") {
    return <WorkflowWorkbenchPage env={props.env} session={props.session} executionId={props.route.executionId} />;
  }
  if (props.sid === undefined) return <Home route={props.route} onNew={props.onNew} />;
  return (
    <Conversation
      state={props.state}
      sid={props.sid}
      now={props.now}
      send={props.send}
      navigate={props.navigate}
      panel={props.panel}
      onPanel={props.onPanel}
    />
  );
}

/** New chat: create on the server, open it, start its venue. */
function useCreate(
  store: ConsoleStore,
  navigate: (route: Route) => void,
  refresh: () => void,
): { run: () => void; error?: string } {
  const [error, setError] = useState<string | undefined>(undefined);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const run = useCallback(() => {
    void store.send({ kind: "session.create" }).then((result) => {
      if (!active.current) return;
      const outcome = createOutcome(result);
      if (!outcome.ok) {
        setError(outcome.error);
        return;
      }
      setError(undefined);
      navigate(outcome.route);
      void store.send(outcome.start);
      refresh();
    });
  }, [store, navigate, refresh]);
  return { run, error };
}

function Home({ route, onNew }: { route: Route; onNew: () => void }): ReactElement {
  return (
    <section className="r4-app-home" aria-label="Start">
      {route.page === "missing" ? <p role="alert">No page at {route.path}</p> : null}
      <p>Pick a session on the left, or start a new one.</p>
      <button type="button" className="r4-app-new" onClick={onNew}>
        New chat
      </button>
    </section>
  );
}

interface ConversationProps {
  state: ConsoleState;
  sid: string;
  now: number;
  send: (command: Command) => void;
  navigate: (route: Route) => void;
  panel: boolean;
  onPanel: (open: boolean) => void;
}

function Conversation(props: ConversationProps): ReactElement {
  const { state, sid, now, send, navigate } = props;
  const ref = useRef<HTMLDivElement>(null);
  const width = useColumns(ref);
  const [expand, toggle] = useExpand(sid);
  const view = sessionView(state.view, sid);
  const parts = threadParts(view, sid, { width, now, expand });
  const [composer, setComposer] = useComposer(sid, parts.running, send);
  const titles = useTaskTitles(state, sid);
  const stop = () => send({ kind: "turn.stop", sid });
  return (
    <div className="r4-app-conversation" ref={ref}>
      <ThreadPane sid={sid} parts={parts} label="Conversation" taskTitles={titles} onActivate={toggle} onNavigate={navigate} onStop={stop} send={send} />
      <div className="r4-app-composer">
        <Chips state={state} sid={sid} panel={props.panel} onPanel={props.onPanel} />
        <Composer
          state={composer}
          onState={setComposer}
          onEffect={(effect) => performAction(composerAction(effect, sid), navigate, send)}
          running={parts.running}
          disabled={parts.loading}
        />
      </div>
    </div>
  );
}

function Chips(props: { state: ConsoleState; sid: string; panel: boolean; onPanel: (open: boolean) => void }): ReactElement {
  const session = sessionView(props.state.view, props.sid)?.session;
  return (
    <div className="r4-app-chips">
      <span className="r4-app-chip" title="Model">
        {session?.model || "model"}
      </span>
      <span className="r4-app-chip" title="Mode">
        {session?.mode ?? "chat"}
      </span>
      <button type="button" className="r4-app-chip r4-app-activity" aria-pressed={props.panel} onClick={() => props.onPanel(!props.panel)}>
        Activity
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
}

function Activity(props: ActivityProps): ReactElement {
  const { state, sid, route, now } = props;
  const ref = useRef<HTMLElement>(null);
  const width = useColumns(ref);
  const [list, setList] = useState(initialTaskList);
  const taskId = route.page === "task" ? route.taskId : undefined;
  return (
    <aside className="r4-app-panel" aria-label="Activity" ref={ref}>
      <TaskTree
        state={state.view}
        width={width}
        now={now}
        focusSid={sid}
        list={list}
        onList={setList}
        onEffect={(effect) => props.perform(taskAction(effect, state))}
      />
      {taskId === undefined ? null : <TaskThread {...props} taskId={taskId} width={width} />}
    </aside>
  );
}

function TaskThread(props: ActivityProps & { taskId: string; width: number }): ReactElement {
  const { state, sid, taskId, width, now, send, navigate } = props;
  const [expand, toggle] = useExpand(sid);
  const parts = threadParts(sessionView(state.view, sid), sid, { taskId, width, now, expand });
  const titles = useTaskTitles(state, sid);
  return (
    <ThreadPane
      sid={sid}
      taskId={taskId}
      parts={parts}
      label="Task thread"
      taskTitles={titles}
      onActivate={toggle}
      onNavigate={navigate}
      onStop={() => send({ kind: "task.verb", sid, taskId, verb: "stop" })}
      send={send}
    />
  );
}
