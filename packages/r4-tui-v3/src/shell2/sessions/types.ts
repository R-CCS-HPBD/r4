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
  // 2026-12-24 (audit compute IC-19, IC-25, IC-26): optional, so an entry
  // built before them is still one.
  /** The server's sync word: `local-only`, `remote-only`, `mirrored`,
   * `degraded`; absent when the row names none. */
  sync?: string;
  /** When the session was made (epoch ms). */
  createdAt?: number;
  /** A sub-agent's own session (listed with the filter word `children`). */
  child?: true;
  /** A child's parent session id and agent id. */
  parent?: string;
  agent?: string;
}

/** The server's word for a session that is only in its journal. */
export const REMOTE_ONLY = "remote-only";

/** What the reply of `list_sessions` says of the server's journal (IC-21). */
export interface RemoteStatus {
  available: boolean;
  /** Why it is not; "" when the reply gives no reason. */
  reason: string;
  /** The store's sync mode; `unwired` when no server mirror is set up. */
  mode: string;
}

/** What one reply says beside its rows. */
export interface ListFacts {
  /** Rows of the reply, before any is dropped. */
  count: number;
  remote?: RemoteStatus;
}

/** What the list asks the server for (IC-20): the filter words that are
 * the server's own filters. Absent: every session that is not archived. */
export interface ListQuery {
  state?: string;
  venue?: string;
  archived?: true;
  /** Sub-agent sessions instead of conversations (IC-26). */
  children?: true;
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
  /** A sub-agent's session: Enter opens its log, read-only (IC-26). */
  child?: true;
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
  /** The menu asks before this verb (2026-12-25, `../menu/confirm.ts`). */
  confirm?: SessionVerb;
}

/** The verbs of the `.` menu, by key (classic Sessions pane `p`, `d`, `x`,
 * `t`; `/venue resume` and `/venue start` since 2026-12-24, IC-23). */
export type SessionVerb = "pin" | "archive" | "export" | "stop" | "pause" | "resume" | "serve";

export const SESSION_VERB_KEYS: Readonly<Record<string, SessionVerb>> = {
  p: "pin",
  a: "archive",
  x: "export",
  t: "stop",
  z: "pause",
  r: "resume",
  s: "serve",
};

/** What each key of the menu does, as the footer says it. */
export const SESSION_VERB_WORDS: Readonly<Record<SessionVerb, string>> = {
  pin: "p pin/unpin",
  archive: "a archive",
  export: "x export",
  stop: "t stop remote",
  pause: "z pause",
  resume: "r resume",
  serve: "s run on server",
};

/** The menu's footer for a row every verb fits (`./verbs.ts` `verbHints`
 * names only the verbs the selected row takes). */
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
  /** A move past the last row: the list may hold more (IC-20). */
  | { kind: "more" }
  /** `confirmed`: the question before it was answered yes. */
  | { kind: "verb"; verb: SessionVerb; id: string; confirmed?: true }
  /** The row the menu or the rename was opened on is not listed any more:
   * nothing was sent (2026-12-25). */
  | { kind: "gone"; what: "menu" | "rename" };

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
/** The list never asks for more rows than this (IC-20: past the first 50). */
export const LIST_LIMIT_MAX = 500;
export const LIST_TIMEOUT_MS = 30_000;
/** A refresh that is not forced does nothing this soon after a good one. */
export const REFRESH_MIN_MS = 5_000;
