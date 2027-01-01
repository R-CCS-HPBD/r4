/**
 * The app's view of the browser: fetch, EventSource, location, history,
 * clock, document title. App.tsx takes an AppEnv so tests drive it with
 * doubles; `browserEnv()` is the real one (main.tsx). Written by the lane.
 */

import { projectHeaders } from "./lib/auth";
import type { EventSourceFactory, EventSourceLike, FetchLike } from "./ui";
import { type ApiFetch, NARROW_QUERY } from "./types";

type CommandInit = Parameters<FetchLike>[1] & { signal?: AbortSignal };

/** Compatible extension of the shared transport's POST fetch. */
export type CommandFetch = (url: string, init: CommandInit) => ReturnType<FetchLike>;

export interface AppEnv {
  /** The app's non-stream calls (lib/api.ts). */
  fetch: ApiFetch;
  /** The Transport's POSTs (console-ui `SseOptions.fetch`), plus cancellation. */
  commandFetch: CommandFetch;
  eventSource: EventSourceFactory;
  /** Where the app is served (`appBase` of the build's BASE_URL). */
  base: string;
  pathname(): string;
  /** Add a history entry for `path` (no reload). */
  push(path: string): void;
  /** Back and forward; returns the cancel function. */
  onPopState(listener: () => void): () => void;
  now(): number;
  setTitle(title: string): void;
  /** Leave the app for a server page (sign-in). */
  assign(url: string): void;
  /** Open a server page (sign-in) in a new tab, so that this page and what
   * is typed on it stay; false when the browser did not open one. */
  open(url: string): boolean;
  /** Is the layout narrow (the Activity panel takes the conversation's
   * place; app.css)? Absent: wide. */
  narrow?(): boolean;
  /** Call `listener` when `narrow()` changes (a resize, a rotation);
   * returns the cancel function. Absent: it never changes. */
  onNarrowChange?(listener: () => void): () => void;
}

function requestSignal(scope: AbortSignal, requested: AbortSignal | undefined): AbortSignal {
  if (requested === undefined || requested === scope) return scope;
  return AbortSignal.any([scope, requested]);
}

/** The selected project wins over every caller header, including old casing. */
function boundHeaders(current: Record<string, string>, project: string): Record<string, string> {
  const headers = { ...current };
  for (const name of Object.keys(headers)) {
    if (name.toLowerCase() === "x-project-id") delete headers[name];
  }
  return { ...headers, ...projectHeaders({ project }) };
}

function scopedInit<T extends { headers: Record<string, string>; signal?: AbortSignal }>(
  init: T,
  project: string,
  signal: AbortSignal,
): T {
  return { ...init, headers: boundHeaders(init.headers, project), signal: requestSignal(signal, init.signal) };
}

/** Per-identity facade: no shared state, and unmount aborts every unscoped
 * page fetch/poll/command while retaining a caller's own cancellation. */
export function scopedAppEnv(env: AppEnv, project: string, signal: AbortSignal): AppEnv {
  return {
    ...env,
    fetch: (url, init) => env.fetch(url, scopedInit(init, project, signal)),
    commandFetch: (url, init) => env.commandFetch(url, scopedInit(init, project, signal)),
  };
}

/** A new tab for `url`, cut off from this page (`opener`); false when the
 * browser opened none. Not the `noopener` feature: with it `window.open`
 * answers null also when the tab opened. */
function openTab(url: string): boolean {
  const tab = window.open(url, "_blank");
  if (tab === null) return false;
  tab.opener = null;
  return true;
}

export function browserEnv(base: string): AppEnv {
  const fetchFn = window.fetch.bind(window);
  return {
    fetch: (url, init) => fetchFn(url, init),
    commandFetch: (url, init) => fetchFn(url, init),
    // Same-origin stream: the cookie goes with it. The DOM type is wider in
    // its handler parameter types than EventSourceLike; the shapes match.
    eventSource: (url) => new EventSource(url) as unknown as EventSourceLike,
    base,
    pathname: () => window.location.pathname,
    push: (path) => window.history.pushState(null, "", path),
    onPopState: (listener) => {
      window.addEventListener("popstate", listener);
      return () => window.removeEventListener("popstate", listener);
    },
    now: () => Date.now(),
    setTitle: (title) => {
      document.title = title;
    },
    assign: (url) => window.location.assign(url),
    open: (url) => openTab(url),
    narrow: () => window.matchMedia(NARROW_QUERY).matches,
    onNarrowChange: (listener) => {
      const query = window.matchMedia(NARROW_QUERY);
      query.addEventListener("change", listener);
      return () => query.removeEventListener("change", listener);
    },
  };
}
