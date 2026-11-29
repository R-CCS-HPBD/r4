/**
 * React glue of the app (written by the lane): each hook holds one piece
 * of state and calls the pure modules. No logic of its own beyond wiring.
 */

import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { scopedAppEnv, type AppEnv } from "./env";
import { listSessions, loadAuth, logout } from "./lib/api";
import { parseAuthSession, projectHeaders, sessionWithProject } from "./lib/auth";
import { drainQueue } from "./lib/effects";
import { parseRoute, routePath, sameRoute } from "./lib/route";
import { columnsFor } from "./lib/thread";
import type { AuthSession, AuthStatus, Route, SessionSummary } from "./types";
import { API_BASE } from "./types";
import {
  type Command,
  type ComposerState,
  type ConsoleStore,
  createConsoleStore,
  createSseTransport,
  emptyComposer,
} from "./ui";

/** What the gate says when the server refused to end the session: the
 * cookie may still be live, so the app never claims a sign-out. */
const SIGN_OUT_REFUSED: AuthStatus = {
  kind: "error",
  message: "Sign-out failed: you may still be signed in.",
};

interface AuthHook {
  status: AuthStatus;
  signOut: () => void;
  selectProject: (project: string) => void;
}

/** The sign-in state and browser project context. Every async completion is
 * generation-checked, so a response cannot cross logout or a selection. */
export function useAuth(env: AppEnv): AuthHook {
  const [status, setStatus] = useState<AuthStatus>({ kind: "loading" });
  const current = useRef(status);
  current.current = status;
  const generation = useRef(0);
  const authRequest = useRef<AbortController | null>(null);
  const logoutRequest = useRef<AbortController | null>(null);
  useEffect(() => {
    const own = ++generation.current;
    const controller = new AbortController();
    authRequest.current?.abort();
    authRequest.current = controller;
    setStatus({ kind: "loading" });
    void loadAuth(env.fetch, parseAuthSession, {}, controller.signal).then((next) => {
      if (generation.current === own) setStatus(next);
    });
    return () => {
      controller.abort();
      if (generation.current === own) generation.current += 1;
    };
  }, [env]);
  useEffect(
    () => () => {
      generation.current += 1;
      authRequest.current?.abort();
      logoutRequest.current?.abort();
    },
    [],
  );
  const signOut = useCallback(() => {
    if (current.current.kind === "signing-out") return;
    const own = ++generation.current;
    authRequest.current?.abort();
    logoutRequest.current?.abort();
    const controller = new AbortController();
    logoutRequest.current = controller;
    setStatus({ kind: "signing-out" });
    void logout(env.fetch, controller.signal).then((ok) => {
      if (generation.current === own) setStatus(ok ? { kind: "signed-out" } : SIGN_OUT_REFUSED);
    });
  }, [env]);
  const selectProject = useCallback((project: string) => {
    if (current.current.kind !== "signed-in") return;
    const session = sessionWithProject(current.current.session, project);
    if (session === current.current.session) return;
    generation.current += 1;
    authRequest.current?.abort();
    setStatus({ kind: "signed-in", session });
  }, []);
  return { status, signOut, selectProject };
}

/** All resource calls of one mounted user/project context share cancellation. */
export function useScopedEnv(env: AppEnv, project: string): AppEnv {
  const pair = useMemo(() => {
    const controller = new AbortController();
    return { controller, env: scopedAppEnv(env, project, controller.signal) };
  }, [env, project]);
  useEffect(
    () => () => {
      pair.controller.abort();
    },
    [pair],
  );
  return pair.env;
}

/** One store over one SSE transport per signed-in project; closed on unmount. */
export function useStore(env: AppEnv, session: AuthSession): ConsoleStore {
  const headers = useMemo(() => projectHeaders(session), [session]);
  const pair = useMemo(() => {
    const transport = createSseTransport({
      base: API_BASE,
      eventSource: env.eventSource,
      fetch: env.commandFetch,
      headers,
    });
    return { transport, store: createConsoleStore(transport) };
  }, [env, headers]);
  useEffect(
    () => () => {
      pair.store.dispose();
      pair.transport.close();
    },
    [pair],
  );
  return pair.store;
}

/** The route of the address bar, and `navigate` (pushes history). */
export function useRoute(env: AppEnv): [Route, (route: Route) => void] {
  const [route, setRoute] = useState<Route>(() => parseRoute(env.pathname(), env.base));
  const current = useRef(route);
  current.current = route;
  useEffect(() => env.onPopState(() => setRoute(parseRoute(env.pathname(), env.base))), [env]);
  const navigate = useCallback(
    (next: Route) => {
      if (sameRoute(current.current, next)) return;
      current.current = next;
      env.push(routePath(next, env.base));
      setRoute(next);
    },
    [env],
  );
  return [route, navigate];
}

/** The server's session list; `refresh` reads it again. */
export function useSessionList(
  env: AppEnv,
  session: AuthSession,
): { sessions: SessionSummary[]; error?: string; refresh: () => void } {
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [error, setError] = useState<string | undefined>(undefined);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    const controller = new AbortController();
    void listSessions(env.fetch, projectHeaders(session), API_BASE, controller.signal).then((result) => {
      if (!live) return;
      setError(result.ok ? undefined : result.error);
      if (result.ok) setSessions(result.sessions);
    });
    return () => {
      live = false;
      controller.abort();
    };
  }, [env, session, tick]);
  const refresh = useCallback(() => setTick((n) => n + 1), []);
  return { sessions, error, refresh };
}

/** The clock, ticking every `ms`. */
export function useNow(env: AppEnv, ms = 1000): number {
  const [now, setNow] = useState(() => env.now());
  useEffect(() => {
    const id = setInterval(() => setNow(env.now()), ms);
    return () => clearInterval(id);
  }, [env, ms]);
  return now;
}

/** Columns of the element at `ref` (`columnsFor` of its width), following
 * resizes where ResizeObserver exists. */
export function useColumns(ref: RefObject<HTMLElement | null>): number {
  const [columns, setColumns] = useState(() => columnsFor(0));
  useEffect(() => {
    const element = ref.current;
    if (element === null) return undefined;
    const measure = () => setColumns(columnsFor(element.clientWidth));
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return columns;
}

/** Open / closed blocks of a Thread: `toggle(id)` flips one.
 *
 * The open set belongs to `scope` (the session id): block ids are unique
 * only within a session (`t1:tool:c1` exists in every session), so a new
 * scope starts with every block closed. */
export function useExpand(scope: string): [Readonly<Record<string, number>>, (id: string) => void] {
  const [owned, setOwned] = useState<{ scope: string; open: Readonly<Record<string, number>> }>({ scope, open: {} });
  const toggle = useCallback(
    (id: string) => setOwned((current) => ({ scope, open: toggled(current.scope === scope ? current.open : {}, id) })),
    [scope],
  );
  return [owned.scope === scope ? owned.open : NONE_OPEN, toggle];
}

const NONE_OPEN: Readonly<Record<string, number>> = Object.freeze({});

function toggled(open: Readonly<Record<string, number>>, id: string): Readonly<Record<string, number>> {
  const next = { ...open };
  if (next[id]) delete next[id];
  else next[id] = 1;
  return next;
}

/** The composer of session `sid`: its state, reset when the session
 * changes, and queued messages sent when the running turn ends.
 *
 * A session change is checked first, in the same effect: the composer
 * still holds the previous session's queue on that render, and the
 * previous session's `running` edge must not drain it into the new one. */
export function useComposer(
  sid: string,
  running: boolean,
  send: (command: Command) => void,
): [ComposerState, (state: ComposerState) => void] {
  const [composer, setComposer] = useState<ComposerState>(emptyComposer);
  const owner = useRef(sid);
  const wasRunning = useRef(running);
  useEffect(() => {
    if (owner.current !== sid) {
      owner.current = sid;
      wasRunning.current = running;
      setComposer(emptyComposer());
      return;
    }
    const drained = drainQueue(composer, wasRunning.current, running, sid);
    wasRunning.current = running;
    if (drained.command === undefined) return;
    setComposer(drained.state);
    send(drained.command);
  }, [composer, running, sid, send]);
  return [composer, setComposer];
}
