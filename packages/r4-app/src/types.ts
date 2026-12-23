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
 *   csp.ts, vite.config.ts, App.tsx, hooks.ts, env.ts, main.tsx         the lane
 *
 * Shared code comes from `./ui` only (the console-ui package and the core).
 */

import type { Ask, Command, Row } from "./ui";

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
  | { page: "media" }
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

export type ListResult = { ok: true; sessions: SessionSummary[] } | { ok: false; error: string };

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
}

/** What a ThreadPane draws. */
export interface ThreadParts {
  /** No SessionView yet (the stream has not delivered its snapshot). */
  loading: boolean;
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
}

export const LIMITED_NOTICE = "Limited detail: this session's venue sends text and tool lines only.";
export const STALE_NOTICE = "Reconnecting: some updates were missed; a fresh copy is on its way.";
/** Columns the Thread never goes below or above. */
export const MIN_COLUMNS = 40;
export const MAX_COLUMNS = 160;
/** Width of one monospace character at the app's font size, in px. */
export const CHAR_PX = 8.4;

// ── Effects (lib/effects.ts) ────────────────────────────────────────────────

/** What the mount does for a key or click: go somewhere, send a command,
 * or nothing. */
export type AppAction = { kind: "navigate"; route: Route } | { kind: "send"; command: Command } | { kind: "none" };

/** The outcome of `session.create`: where to go and the command that
 * starts the new session's venue. */
export type CreateOutcome =
  | { ok: true; sid: string; route: Route; start: Command }
  | { ok: false; error: string };

/** The document title's suffix. */
export const APP_TITLE = "R4";
