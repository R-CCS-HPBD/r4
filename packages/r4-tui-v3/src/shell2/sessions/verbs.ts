/**
 * Which verbs of the `.` menu a session takes, and why one is refused
 * (audit compute IC-23 and IC-25, 2026-12-24). Pure.
 *
 * Before, every verb was sent for every row and the server's error was the
 * toast. The classic pane's rules (`routes/sessions.tsx`): a session that
 * is only in the server's journal has no local row, so it cannot be
 * pinned, archived, exported or renamed until it is opened once; a remote
 * runtime is stopped, paused or resumed only where there is one; "run on
 * the server" moves the session on screen.
 */

import { isRemoteOnly, onServer } from "./entry";
import { CONFIRM_NO } from "./inbox-keys";
import { KEY } from "../keys-vocab";
import { KEEP_LABEL } from "../menu/confirm";
import { type SessionEntry, type SessionVerb, SESSION_VERB_KEYS, SESSION_VERB_WORDS } from "./types";

// A refusal is a toast: each fits the footer at 80 columns (seen in frames
// 2026-12-25; a longer one was cut to its first words).
export const REFUSE_REMOTE_ONLY = "only on the server: open it once (Enter), then this works";
export const REFUSE_LOCAL = "this session runs here: nothing on the server to act on";
export const REFUSE_CHILD = "a sub-agent's session is read-only: Enter opens its log";
export const REFUSE_NOT_ON_SCREEN = "only the session on screen can move: open it first (Enter)";
export const REFUSE_ON_SERVER = "this session already runs on the server";
export const REFUSE_UNLISTED = "this session is not saved yet: send a message first";

/** The menu's letter for the rename, and its row. */
export const RENAME_LETTER = "n";
const RENAME_WORD = `${RENAME_LETTER} rename`;

export interface VerbFacts {
  /** The listed entry; undefined for an open session the server does not list. */
  entry: SessionEntry | undefined;
  /** The row is the session on screen. */
  current: boolean;
}

const LOCAL_ROW: ReadonlySet<SessionVerb> = new Set(["pin", "archive", "export"]);
const RUNTIME: ReadonlySet<SessionVerb> = new Set(["stop", "pause", "resume"]);

/** `serve` (run on the server): the session on screen, not yet there. */
function serveRefusal(facts: VerbFacts): string {
  if (!facts.current) return REFUSE_NOT_ON_SCREEN;
  return onServer(facts.entry) ? REFUSE_ON_SERVER : "";
}

/** Why `verb` cannot run on this row; "" when it can. */
export function verbRefusal(verb: SessionVerb, facts: VerbFacts): string {
  if (facts.entry?.child) return REFUSE_CHILD;
  if (verb === "serve") return serveRefusal(facts);
  if (facts.entry === undefined) return REFUSE_UNLISTED;
  if (LOCAL_ROW.has(verb)) return isRemoteOnly(facts.entry) ? REFUSE_REMOTE_ONLY : "";
  return RUNTIME.has(verb) && !onServer(facts.entry) ? REFUSE_LOCAL : "";
}

/** Why the row cannot be renamed (Ctrl+R); "" when it can. */
export function renameRefusal(entry: SessionEntry | undefined): string {
  if (entry?.child) return REFUSE_CHILD;
  return isRemoteOnly(entry) ? REFUSE_REMOTE_ONLY : "";
}

/** The verbs this row takes, in the menu's order. */
export function verbsFor(facts: VerbFacts): SessionVerb[] {
  return Object.values(SESSION_VERB_KEYS).filter((verb) => verbRefusal(verb, facts) === "");
}

/** The menu's rows for this session: its verbs with their letters, then
 * Esc. A row that takes none says so in its first hint. */
export function verbHints(facts: VerbFacts): string[] {
  const verbs = verbsFor(facts);
  // `p` says which of the two it does on this row: the footer has one row.
  const word = (verb: SessionVerb): string => (verb === "pin" ? (facts.entry?.pinned ? "p unpin" : "p pin") : SESSION_VERB_WORDS[verb]);
  // The rename has a key of its own (Ctrl+R), which the footer has no room
  // for beside `. actions` (2026-12-25): the menu names it.
  const rename = facts.entry !== undefined && renameRefusal(facts.entry) === "" ? [RENAME_WORD] : [];
  const words = verbs.length > 0 ? [...verbs.map(word), ...rename] : ["no verb for this session"];
  return [...words, KEY.back];
}

/** What stands in the menu's rows while it asks before a verb. */
export function questionHints(question: string, verb: SessionVerb): string[] {
  return [question, `${CONFIRM_NO} ${KEEP_LABEL}`, SESSION_VERB_WORDS[verb]];
}
