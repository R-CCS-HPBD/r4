/**
 * The app's view of the browser: fetch, EventSource, location, history,
 * clock, document title. App.tsx takes an AppEnv so tests drive it with
 * doubles; `browserEnv()` is the real one (main.tsx). Written by the lane.
 */

import type { EventSourceFactory, EventSourceLike, FetchLike } from "./ui";
import type { ApiFetch } from "./types";

export interface AppEnv {
  /** The app's non-stream calls (lib/api.ts). */
  fetch: ApiFetch;
  /** The Transport's POSTs (console-ui `SseOptions.fetch`). */
  commandFetch: FetchLike;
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
  };
}
