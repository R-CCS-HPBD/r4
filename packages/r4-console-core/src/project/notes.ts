/**
 * Thread notes (2026-12-04, shell2 parity): a fact about the session that no
 * turn produced, drawn as one dim row in the Thread. The sandbox notice of
 * a local session (ADR-101 D-1) and the unread messages of another session
 * (ADR-114 D-6) are notes.
 *
 * A note is its own closed turn with no user line and one `notice` block,
 * so it never opens, runs or holds a turn of the session. A note has a key:
 * a second note with the same key patches the first one's text instead of
 * adding a row (the unread count goes up, it is not repeated). A snapshot
 * forgets every note: the new session says its own.
 */

import { type Rec } from "../view/fields";
import { type Projection, emit, own, rec, text } from "./state";

/** Note key → the id of its block. */
export type NoteTable = Record<string, string>;
type NoteProjection = Projection & { notes?: NoteTable };

export function notesOf(p: Projection): NoteTable {
  const scoped = p as NoteProjection;
  // No prototype: keys are this module's, but a wire id may follow one day.
  scoped.notes ??= Object.create(null) as Record<string, string>;
  return scoped.notes;
}

/** A snapshot replaced the session: its notes are gone with its turns. */
export function forgetNotes(p: Projection): void {
  (p as NoteProjection).notes = Object.create(null) as Record<string, string>;
}

/** Add the note `key`, or change its text when it is already in the Thread. */
export function upsertNote(p: Projection, at: number, key: string, summary: string): void {
  if (p.sid === null || summary === "") return;
  const notes = notesOf(p);
  const known = own(notes, key);
  if (known !== undefined) {
    emit(p, at, "block.patch", { blockId: known, patch: { summary } });
    return;
  }
  const turnId = `note-${key}-${p.seq + 1}`;
  const blockId = `${turnId}:n1`;
  emit(p, at, "turn.open", { turn: { id: turnId, user: "" } });
  emit(p, at, "block.add", { block: { id: blockId, turnId, kind: "notice", state: "ok", summary } });
  emit(p, at, "turn.close", { turnId, status: "done" });
  notes[key] = blockId;
}

/** The sandbox line of a local session whose sandbox is off: the bridge's
 * own words (`sandbox.notice`), never the console's copy. */
export function sandboxNote(p: Projection, at: number, session: Rec): void {
  const venue = text(session.venue) || "local";
  const sandbox = rec(session.sandbox);
  if (venue !== "local" || text(sandbox.mode) !== "off") return;
  upsertNote(p, at, "sandbox", text(sandbox.notice));
}

function senders(from: unknown): string {
  if (!Array.isArray(from)) return "";
  const names = from.filter((name): name is string => typeof name === "string" && name !== "");
  return names.length > 0 ? ` from ${names.slice(0, 5).join(", ")}` : "";
}

/** The words of `src/commands/session-inbox.ts` (the classic notice). */
export function inboxNoteText(unread: number, from: unknown): string {
  const plural = unread === 1 ? "" : "s";
  return `✉ ${unread} unread message${plural}${senders(from)} — the agent reads them with session_inbox`;
}

/** ADR-114 D-6: `{session_inbox: {session_id, unread, from, latest}}`. Only
 * this session's inbox is shown; another session's line is not a broadcast. */
export function sessionInbox(p: Projection, at: number, payload: Rec): void {
  const unread = payload.unread;
  if (typeof unread !== "number" || !Number.isInteger(unread) || unread <= 0) return;
  if (payload.session_id !== p.sid) return;
  upsertNote(p, at, "inbox", inboxNoteText(unread, payload.from));
}
