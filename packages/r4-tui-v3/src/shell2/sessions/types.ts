/**
 * The seam of the Sessions lane (UI overhaul plan 2026-11-24, lane UX-S5):
 * the Sessions inbox (Ctrl+K), the recent sessions of the idle screen and
 * the terminal title.
 *
 * Every module of this directory is pure or takes its side effects through
 * a parameter. This file has the types and the constants they share; each
 * module's own doc comment states its rules, and the tests under
 * `tests/shell2-sessions/` are the binding text.
 *
 *   list_sessions reply ─ records.ts ─▶ SessionEntry[] ─┐
 *   SessionView ───────── live.ts ────▶ LiveSession[] ──┼─ inbox.ts ─▶ InboxRow[]
 *                                                        │      │
 *   key chord ─ inbox-keys.ts ─▶ InboxState, InboxEffect │      └─ inbox-render.ts ─▶ Row[]
 *   SessionEntry[] ─ recent.ts ─▶ RecentSession[] (idle screen, drawn by the core)
 *   Attention ─ title.ts ─▶ the terminal title
 *   feed.ts: the list as the shell holds it (refresh, rename) over a request port
 *
 * No module here imports a store, route or component of the classic shell
 * (plan UI-D9).
 */

import type { StateKey } from "../../../../r4-console-core/src/render/index";

// ── the session list ────────────────────────────────────────────────────────

/** One conversation of the bridge's `list_sessions` reply. */
export interface SessionEntry {
  id: string;
  /** The server's name; `UNNAMED` when it has none. */
  title: string;
  /** The project id; "" when the row names none. */
  project: string;
  /** "" when the row names none. */
  model: string;
  /** `local`, `frontend`, `cluster:<name>`; "" for a row older than venues. */
  venue: string;
  /** The server's word, lower case: `ongoing`, `stopped`, `completed`,
   * `error`; "" when the row names none. Any other word is kept as it is. */
  state: string;
  /** When the session last moved (epoch ms); undefined when unknown. */
  updatedAt: number | undefined;
  /** Turns so far; 0 when the row has no count. */
  turns: number;
  pinned: boolean;
  archived: boolean;
}

/** The title of a session the server gave no name. */
export const UNNAMED = "(unnamed)";

// ── an open session ─────────────────────────────────────────────────────────

/** What the inbox needs of a session that is open in this console (it has
 * a runtime and a folded view). */
export interface LiveSession {
  id: string;
  /** "" when the session has no title yet. */
  title: string;
  project: string;
  /** Top-level things running (the core's `sessionAttention`). */
  running: number;
  /** Open Asks. */
  needsYou: number;
  /** The oldest open Ask's prompt as one line; "" when none is open. */
  question: string;
  /** The title of the Task that asks; "" when the session itself asks. */
  askFrom: string;
  /** When the oldest open Ask opened (epoch ms); undefined when none. */
  askAt: number | undefined;
}

// ── the inbox ───────────────────────────────────────────────────────────────

export type GroupKey = "needsYou" | "working" | "recent";

/** The groups top to bottom. */
export const GROUP_ORDER: readonly GroupKey[] = ["needsYou", "working", "recent"];

export const GROUP_TITLES: Readonly<Record<GroupKey, string>> = {
  needsYou: "NEEDS YOU",
  working: "WORKING",
  recent: "RECENT",
};

/** One row of the inbox. */
export interface InboxRow {
  id: string;
  title: string;
  project: string;
  group: GroupKey;
  /** The glyph of the row. */
  state: StateKey;
  /** The session is open in this console. */
  open: boolean;
  /** The session on screen. */
  current: boolean;
  /** `2 running · 1 needs you`; "" for a session that is not open or is quiet. */
  counts: string;
  /** The pending question, `reviewer › write results/fit.md?`; "" when none. */
  question: string;
  /** What is known of a session that is not asking: `5 turns`,
   * `failed · 2 turns`, `running on frontend`; may be "". */
  detail: string;
  /** When it last moved (epoch ms); undefined when unknown. */
  at: number | undefined;
}

export interface InboxInput {
  entries: readonly SessionEntry[];
  live: readonly LiveSession[];
  /** The session on screen; "" when none. */
  currentId: string;
  /** What the user typed to filter; default "". */
  filter?: string;
}

/** The page state of the inbox. */
export interface InboxState {
  open: boolean;
  /** The selected row's session id; "" selects the first row. A selection
   * that is not among the rows also falls to the first row. */
  selectedId: string;
  filter: string;
  /** The name being typed while a rename is open; null otherwise. */
  rename: string | null;
  /** The `.` verb menu of the selected row is open (2026-12-04, gap C9).
   * Absent when it is closed. */
  menu?: true;
}

/** The verbs of the `.` menu, by key (classic Sessions pane `p`, `d`, `x`, `t`). */
export type SessionVerb = "pin" | "archive" | "export" | "stop" | "pause";

export const SESSION_VERB_KEYS: Readonly<Record<string, SessionVerb>> = {
  p: "pin",
  a: "archive",
  x: "export",
  t: "stop",
  z: "pause",
};

/** The menu's footer: what each key does. `p` pins or unpins. */
export const SESSION_VERB_HINTS: readonly string[] = ["p pin/unpin", "a archive", "x export", "t stop remote", "z pause remote", "esc back"];

/** What the shell does after a key. The reducer never does it itself.
 * `open`: switch to this session (and resume it when it is not open). */
export type InboxEffect =
  | { kind: "close" }
  | { kind: "open"; id: string }
  | { kind: "new" }
  | { kind: "rename"; id: string; name: string }
  | { kind: "project" }
  | { kind: "refresh" }
  | { kind: "verb"; verb: SessionVerb; id: string };

export interface InboxKeyResult {
  state: InboxState;
  effect?: InboxEffect;
}

/** The chords of the inbox, by the names of `composer/keys.ts` `chordOf`. */
export const INBOX_KEYS = {
  new: "ctrl+n",
  rename: "ctrl+r",
  project: "ctrl+e",
  refresh: "f5",
  toggle: "ctrl+k",
  /** On an empty filter: the verb menu of the selected row. */
  menu: ".",
} as const;

/** A filter or a name is never longer than this (code points). */
export const INBOX_TEXT_MAX = 80;
/** PgUp and PgDn move the selection this many rows. */
export const INBOX_PAGE = 10;

// ── the idle screen ─────────────────────────────────────────────────────────

/** "Recent in <project>" shows at most this many sessions. */
export const IDLE_RECENT_CAP = 5;

// ── the terminal title ──────────────────────────────────────────────────────

export const TITLE_IDLE = "r4";
export const TITLE_WORKING = "r4 · working";
/** Plan section 2.6: an open Ask in any session. */
export const TITLE_NEEDS_YOU = "r4 ? needs you";
/** A title is never longer than this (code points). */
export const TITLE_MAX = 80;

// ── the list as the shell holds it ──────────────────────────────────────────

/** One bridge RPC (`SessionRuntime.request` has this shape). */
export type RequestPort = (method: string, params?: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>;

/** `list_sessions` asks for this many rows. */
export const LIST_LIMIT = 50;
export const LIST_TIMEOUT_MS = 30_000;
/** A refresh that is not forced does nothing this soon after a good one. */
export const REFRESH_MIN_MS = 5_000;
