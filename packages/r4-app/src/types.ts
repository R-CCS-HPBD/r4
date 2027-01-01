/**
 * The seam of `@r4/app` (console overhaul plan 2026-11-24, lane UX-W2, the
 * web MVP of section 5): every type the app's modules share, and the
 * constants. Written by the lane; no worker task.
 *
 * Modules (each pure, or a thin React component over one pure module):
 *
 *   lib/route.ts          deep links: path ⇄ Route under the app's base  (ux-w2-01)
 *   lib/auth.ts           /auth/session answer → AuthSession; labels      (ux-w2-02)
 *   components/AccountBar.tsx  user, project chip, expiry, logout        (ux-w2-02)
 *   lib/api.ts            GET /auth/session, POST /auth/logout, GET /sessions (ux-w2-03)
 *   lib/sidebar.ts        followed sessions + server rows → groups       (ux-w2-04)
 *   components/Sidebar.tsx  New chat, filter, Needs you / Working / Recent (ux-w2-04)
 *   lib/thread.ts         SessionView → thread rows, live line, Ask, crumbs (ux-w2-05)
 *   components/ThreadPane.tsx  one Thread with live line, Stop, Ask card  (ux-w2-05)
 *   lib/effects.ts        composer / Task tree effects → commands, routes  (ux-w2-06)
 *   lib/measure.ts        an element's content box and the font's cell → columns
 *   lib/follow.ts         when a Thread keeps its newest row in view
 *   lib/activate.ts       what a click on a Thread row does, if anything
 *   lib/outcome.ts        a command that did not go through → its notice
 *   outbox.ts, components/SendAlert.tsx  the hook commands go out through; the alert
 *   csp.ts, vite.config.ts, App.tsx, hooks.ts, env.ts, main.tsx         the lane
 *
 * Shared code comes from `./ui` only (the console-ui package and the core).
 */

import type { Ask, Command, Row, StreamStatus } from "./ui";

// ── Places ──────────────────────────────────────────────────────────────────

/** Where the gateway and `r4 web` serve the console routes
 * (contracts/web/v1/routes.json `base`). */
export const API_BASE = "/gw/companion";
/** The sidecar's session answer (plan UI-D6). `r4 web` serves the same path. */
export const AUTH_SESSION_PATH = "/auth/session";
/** Ends the cookie session; same-origin checked by the server. */
export const AUTH_LOGOUT_PATH = "/auth/logout";
/** The token-paste sign-in page (plan UI-D6, the bootstrap login). */
export const AUTH_LOGIN_PATH = "/auth/web-login";
/** How many session rows the sidebar asks for. */
export const SESSION_LIST_LIMIT = 50;

// ── Routes (lib/route.ts) ───────────────────────────────────────────────────

/** A page of the app. Ids are decoded path segments; lib/route.ts is the
 * only module that turns a Route into an address or parses an address back. */
export type Route =
  | { page: "home" }
  | { page: "session"; sid: string }
  | { page: "task"; sid: string; taskId: string }
  | { page: "models" }
  /** Media review; with `executionId`, that run's outputs are loaded on arrival. */
  | { page: "media"; executionId?: string }
  | { page: "workflows" }
  | { page: "workflow"; executionId: string }
  /** A path under the app that names no page; `path` is what was asked. */
  | { page: "missing"; path: string };

// ── Sign-in state (lib/auth.ts, lib/api.ts) ─────────────────────────────────

export type MembershipMode = "token" | "live" | "enforce" | "local";

/** What the app knows about the signed-in user. Built only from the fields
 * the server chose to send; the token is never seen (cookie-only). */
export interface AuthSession {
  /** The user id (`user_id` of the gateway, `user` of `r4 web`). Never "". */
  user: string;
  /** "" when the server sent none. */
  email: string;
  admin: boolean;
  /** The selected project; "" when none. */
  project: string;
  /** Projects the user belongs to, in the server's order. */
  memberships: string[];
  membershipMode: MembershipMode;
  /** When the session ends, epoch MILLISECONDS; null when unknown. */
  expiresAt: number | null;
  /** True for `r4 web` (a laptop session; no sign-out needed). */
  local: boolean;
}

export type AuthStatus =
  | { kind: "loading" }
  | { kind: "signed-in"; session: AuthSession }
  /** The logout request is pending; the old identity is already unmounted. */
  | { kind: "signing-out" }
  /** 401, or a completed logout: the app shows the sign-in link. */
  | { kind: "signed-out" }
  | { kind: "error"; message: string };

/** Whether the project chip may switch, and why not. */
export interface ProjectSwitch {
  enabled: boolean;
  /** Set when `enabled` is false: a short sentence shown as the chip's title. */
  reason?: string;
}

// ── HTTP (lib/api.ts) ───────────────────────────────────────────────────────

/** The part of `window.fetch` the app's non-stream calls use. */
export type ApiFetch = (
  url: string,
  init: {
    method: "GET" | "POST";
    headers: Record<string, string>;
    body?: string;
    credentials: "same-origin";
    /** Cancels this request when its owning identity or caller goes away. */
    signal?: AbortSignal;
  },
) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

/** One row of `GET /sessions` (contracts/web/v1 `sessions.list`). */
export interface SessionSummary {
  sid: string;
  /** The row's `name`; "" when none. */
  title: string;
  /** `ongoing`, `stopped`, `completed`, `error`, `archived`, or what the
   * server sent; "" when none. */
  state: string;
  /** "" when none. */
  venue: string;
  /** `updated_at` as epoch ms; 0 when absent or unreadable. */
  updatedAt: number;
}

export type ListResult =
  | { ok: true; sessions: SessionSummary[] }
  /** `status`: the HTTP status, when there was an answer. */
  | { ok: false; error: string; status?: number };

// ── Thread (lib/thread.ts) ──────────────────────────────────────────────────

/** One step of the breadcrumb above a Task's Thread. */
export interface Crumb {
  label: string;
  route: Route;
}

export interface ThreadOptions {
  /** Draw this Task's Thread instead of the session's. */
  taskId?: string;
  /** Columns the renderer lays text out in (`columnsFor`). */
  width: number;
  /** The clock, epoch ms. */
  now: number;
  /** Per block or fold id: 1 open, 2 open with the whole body. */
  expand?: Readonly<Record<string, number>>;
  /** The focused block or fold id. */
  focus?: string;
  /** Minutes east of UTC for `hh:mm`. */
  tzOffsetMin?: number;
  /** The state of the session's op stream (`ConsoleState.streams[sid]`). */
  stream?: StreamStatus;
  /** Is the session in the server's list: true, false, or undefined when
   * the list cannot tell (not loaded, failed, or cut at its limit). */
  listed?: boolean;
}

/**
 * Where a Thread is on its way to showing a session (UX review 2026-12-30,
 * web-next-rubric-04: four different displays, never one welcome screen):
 *
 *   loading   no snapshot yet; the stream is connecting or open
 *   retrying  no snapshot yet; the server cannot be reached, the browser
 *             tries again by itself
 *   failed    no snapshot, and the stream ended: the server refused it
 *   missing   as `failed`, and the server's list does not have the session
 *   ready     the session is on screen
 */
export type ThreadPhase = "loading" | "retrying" | "failed" | "missing" | "ready";

/** What each phase but `ready` says in the Thread. */
export const PHASE_TEXT: Record<Exclude<ThreadPhase, "ready">, string> = {
  loading: "Loading conversation…",
  retrying: "Cannot reach the server to load this conversation. Trying again…",
  failed: "This conversation could not be loaded: the server did not answer or refused.",
  missing: "This conversation was not found. It may have been removed, or the address may be wrong.",
};

/** The document title of each phase but `ready`. */
export const PHASE_TITLE: Record<Exclude<ThreadPhase, "ready">, string> = {
  loading: "Loading",
  retrying: "Reconnecting",
  failed: "Not loaded",
  missing: "Not found",
};

/** What a ThreadPane draws. */
export interface ThreadParts {
  /** `phase` is `loading`: nothing to show yet, and it is on its way. */
  loading: boolean;
  /** Loading, unreachable, refused, not found, or on screen. */
  phase: ThreadPhase;
  /** The core's rows of region `thread`, in order. */
  thread: Row[];
  /** The core's rows of region `live` (the live line); [] when idle. */
  live: Row[];
  /** A turn of this Thread runs: the Stop button shows. */
  running: boolean;
  /** `session.detail` is `limited` (a remote session before UX-V4). */
  limited: boolean;
  /** One line above the Thread: LIMITED_NOTICE, STALE_NOTICE, or absent. */
  notice?: string;
  /** The open Ask whose card shows above the composer. */
  ask?: Ask;
  /** [] for a session's Thread; for a Task: session, ancestors, the Task. */
  crumbs: Crumb[];
  /** The workflow run a Task's Thread belongs to: its id as the Workflows
   * page lists it, and the page that shows the run and its outputs. */
  run?: RunLink;
  /** The session's last turn failed at the model (rate limit, model
   * error, timeout) and nothing runs: its message can be sent again. */
  retry?: TurnRetry;
}

export interface TurnRetry {
  /** The failed turn: a resend is asked once per turn. */
  turnId: string;
  /** The user's message of the failed turn. */
  text: string;
}

export interface RunLink {
  /** The execution id. */
  id: string;
  route: Route;
}

export const LIMITED_NOTICE = "Limited detail: this conversation's venue sends text and tool lines only.";
export const STALE_NOTICE = "Reconnecting: some updates were missed; a fresh copy is on its way.";
/** What an empty Task Thread says (nothing recorded is not "loading"). */
export const EMPTY_TASK_THREAD = "Nothing recorded for this step yet.";
/** Columns a measured Thread never goes below or above. The floor is low
 * on purpose: a phone (about 39 columns at 375 px) must get its true count,
 * or its rows are wider than its box. */
export const MIN_COLUMNS = 20;
export const MAX_COLUMNS = 160;
/** Columns before the box could be measured (no layout yet). */
export const UNMEASURED_COLUMNS = 40;
/** Width of one monospace character in px when the font's cell cannot be
 * measured. Never narrower than a real cell at 16 px (0.6 em = 9.6 px), so
 * the fallback cannot make rows wider than their box. */
export const CHAR_PX = 9.7;
/** The narrow layout, where the Activity panel takes the conversation's
 * place. The same condition as the `@media` rule in app.css. */
export const NARROW_QUERY = "(max-width: 56rem)";

// ── Effects (lib/effects.ts) ────────────────────────────────────────────────

/** What the mount does for a key or click: go somewhere, send a command,
 * close the Activity panel, or nothing. */
export type AppAction =
  | { kind: "navigate"; route: Route }
  | { kind: "send"; command: Command }
  /** Close the Activity panel and go back to the conversation. */
  | { kind: "close" }
  | { kind: "none" };

/** The outcome of `session.create`: where to go and the command that
 * starts the new session's venue. */
export type CreateOutcome =
  | { ok: true; sid: string; route: Route; start: Command }
  | { ok: false; error: string };

/** The document title's suffix. */
export const APP_TITLE = "R4";
