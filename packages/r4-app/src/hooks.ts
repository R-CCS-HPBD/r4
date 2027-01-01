/**
 * React glue of the app (written by the lane): each hook holds one piece
 * of state and calls the pure modules. No logic of its own beyond wiring.
 */

import { type Dispatch, type RefObject, type SetStateAction, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { scopedAppEnv, type AppEnv } from "./env";
import { listArchived, listSessions, loadAuth, logout } from "./lib/api";
import { parseAuthSession, projectHeaders, sessionWithProject } from "./lib/auth";
import { type Activation, expandAfter } from "./lib/activate";
import { drainQueue } from "./lib/effects";
import { boxWidth, cellWidth } from "./lib/measure";
import { createPeeker } from "./lib/peek";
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

export interface SessionListHook {
  sessions: SessionSummary[];
  /** The archived conversations the server has; the last answer stays when
   * they cannot be read (the list itself says what is wrong). */
  archived: SessionSummary[];
  error?: string;
  /** The list was read at least once. */
  loaded: boolean;
  /** The server is being asked. */
  loading: boolean;
  refresh: () => void;
}

/** The server's session list; `refresh` reads it again. `onStatus` gets
 * the HTTP status of a refusal (the mount learns of a 401 there). */
export function useSessionList(env: AppEnv, session: AuthSession, onStatus?: (status: number) => void): SessionListHook {
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [archived, setArchived] = useState<SessionSummary[]>([]);
  const [error, setError] = useState<string | undefined>(undefined);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const report = useRef(onStatus);
  report.current = onStatus;
  useEffect(() => {
    let live = true;
    const controller = new AbortController();
    // After the list was answered: a server that refuses is asked once.
    const readArchived = (): void =>
      void listArchived(env.fetch, projectHeaders(session), API_BASE, controller.signal).then((result) => {
        if (live && result.ok) setArchived(result.sessions);
      });
    setLoading(true);
    void listSessions(env.fetch, projectHeaders(session), API_BASE, controller.signal).then((result) => {
      if (!live) return;
      setLoading(false);
      setError(result.ok ? undefined : result.error);
      if (result.ok) {
        setSessions(result.sessions);
        setLoaded(true);
        readArchived();
      } else if (result.status !== undefined) report.current?.(result.status);
    });
    return () => {
      live = false;
      controller.abort();
    };
  }, [env, session, tick]);
  const refresh = useCallback(() => setTick((n) => n + 1), []);
  return { sessions, archived, error, loaded, loading, refresh };
}

function pageVisible(): boolean {
  return document.visibilityState !== "hidden";
}

/**
 * Looks at the conversations `sids` in the background, so that the list
 * can show which of them wait for the user before one is opened (UX review
 * 2026-12-30, web-next-persona-10). No stream is held for it: each is
 * opened for a moment and closed again (lib/peek.ts), so a page at rest
 * holds only the stream of `current`, the conversation on screen.
 *
 * Nothing is looked at while the page is hidden; everything is looked at
 * again when it is shown. The look under way ends on unmount.
 */
export function useBackgroundFollow(store: ConsoleStore, sids: readonly string[], current?: string): void {
  const onScreen = useRef(current);
  onScreen.current = current;
  const peeker = useMemo(() => createPeeker(store, { current: () => onScreen.current, visible: pageVisible }), [store]);
  const key = sids.join("\n");
  useEffect(() => {
    const wake = () => {
      if (pageVisible()) peeker.wake();
    };
    document.addEventListener("visibilitychange", wake);
    return () => {
      document.removeEventListener("visibilitychange", wake);
      peeker.stop();
    };
  }, [peeker]);
  useEffect(() => peeker.want(key === "" ? [] : key.split("\n")), [peeker, key]);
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

/** Calls `measure` when one of `elements` changes size (where
 * ResizeObserver exists); returns the cancel function. */
function observeSizes(elements: readonly (Element | null)[], measure: () => void): (() => void) | undefined {
  if (typeof ResizeObserver === "undefined") return undefined;
  const observer = new ResizeObserver(measure);
  for (const element of elements) if (element !== null) observer.observe(element);
  return () => observer.disconnect();
}

/**
 * Columns that fit where the rows are drawn: `columnsFor` of a content
 * width and of the width of one character.
 *
 * - The box is the first descendant of the element at `ref` that matches
 *   `within` (the scroller that holds the rows, so a scrollbar is not
 *   counted), or the element itself when there is none.
 * - The character is measured on the hidden `probe` element, which
 *   carries the Thread's font (lib/measure.ts).
 * Measured before paint, and again when the element, the box or the probe
 * changes size (a resize, a scrollbar, a web font that arrives late).
 */
export function useColumns(
  ref: RefObject<HTMLElement | null>,
  probe: RefObject<HTMLElement | null>,
  within: string,
): number {
  const [columns, setColumns] = useState(() => columnsFor(0));
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) return undefined;
    const measure = () => setColumns(columnsFor(boxWidth(element, within), cellWidth(probe.current)));
    measure();
    return observeSizes([element, element.querySelector(within), probe.current], measure);
  }, [ref, probe, within]);
  return columns;
}

/** Open / closed blocks of a Thread: `apply(activation)` opens or closes
 * what the activation names (lib/activate.ts `expandAfter`).
 *
 * The open set belongs to `scope` (the session id): block ids are unique
 * only within a session (`t1:tool:c1` exists in every session), so a new
 * scope starts with every block closed. */
export function useExpand(scope: string): [Readonly<Record<string, number>>, (act: Activation) => void] {
  const [owned, setOwned] = useState<{ scope: string; open: Readonly<Record<string, number>> }>({ scope, open: {} });
  const apply = useCallback(
    (act: Activation) =>
      setOwned((current) => ({ scope, open: expandAfter(current.scope === scope ? current.open : NONE_OPEN, act) })),
    [scope],
  );
  return [owned.scope === scope ? owned.open : NONE_OPEN, apply];
}

const NONE_OPEN: Readonly<Record<string, number>> = Object.freeze({});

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
): [ComposerState, Dispatch<SetStateAction<ComposerState>>] {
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
