/**
 * Lines the console itself leaves in the Thread (UX review 2026-12-30,
 * finding tui-next rubric-17): a run started from the run form was a toast,
 * gone in seconds, and the Thread carried no line that a run was started or
 * what its id is.
 *
 * A note is drawn as the core draws its own notes (`project/notes.ts`): a
 * closed turn with no user line and one `notice` block. Its turn id starts
 * with `note-`, so it is never taken for a turn of the session (the first
 * screen, the footer of a failed turn, rewind), and its block id with
 * `local:`, so no bridge call is made for it (`local-rows.ts`).
 *
 * Notes are kept per session while the console is open; nothing is written
 * to disk and nothing is sent to the agent. `withConsoleNotes` is pure: the
 * view the runtime holds is not changed.
 */

import type { Block, SessionView, Turn } from "../../../../r4-console-core/src/view/index";
import { tableList } from "../../../../r4-console-core/src/view/state";
import { LOCAL_PREFIX } from "./local-rows";

export interface ConsoleNote {
  /** Its number in the session, from 1. */
  n: number;
  at: number;
  text: string;
  /** The slash line Enter on the note runs (the run it names, the form of
   * a run that did not start). Absent: Enter does nothing there, and the
   * footer does not name it (2026-12-31, review of rubric-17). */
  open?: string;
}

/** A session keeps its newest notes; the oldest go first. */
export const NOTES_KEPT = 50;

export class ConsoleNotes {
  private readonly bySession = new Map<string, readonly ConsoleNote[]>();
  private next = 1;

  add(sid: string, text: string, at: number, open?: string): void {
    if (sid === "" || text.trim() === "") return;
    const note: ConsoleNote = { n: this.next, at, text, ...(open === undefined || open === "" ? {} : { open }) };
    const notes = [...this.of(sid), note].slice(-NOTES_KEPT);
    this.next += 1;
    this.bySession.set(sid, notes);
  }

  /** The notes of a session, oldest first; the same array until one is added. */
  of(sid: string): readonly ConsoleNote[] {
    return this.bySession.get(sid) ?? NONE;
  }
}

const NONE: readonly ConsoleNote[] = [];

export function noteTurnId(note: ConsoleNote): string {
  return `note-console-${note.n}`;
}

const NOTE_BLOCK = `${LOCAL_PREFIX}note:`;

export function noteBlockId(note: ConsoleNote): string {
  return `${NOTE_BLOCK}${note.n}`;
}

/** The id names a console note's block (the Thread object of a note). */
export function isNoteBlock(id: string | undefined): boolean {
  return id !== undefined && id.startsWith(NOTE_BLOCK);
}

/** The note whose block has this id, among a session's notes. */
export function noteOfBlock(notes: readonly ConsoleNote[], id: string | undefined): ConsoleNote | undefined {
  return isNoteBlock(id) ? notes.find((note) => noteBlockId(note) === id) : undefined;
}

/** The footer keys of the Thread while a note is selected: `enter open`
 * only when Enter opens something (decision D8). `keys` are the Thread's
 * own, `open` the word for Enter. */
export function noteFooterKeys(keys: readonly string[], open: string, note: ConsoleNote | undefined): readonly string[] {
  return note === undefined || note.open !== undefined ? keys : keys.filter((key) => key !== open);
}

function noteTurn(view: SessionView, note: ConsoleNote, seq: number): Turn {
  const id = noteTurnId(note);
  const block: Block = { id: noteBlockId(note), turnId: id, kind: "notice", state: "ok", startedAt: note.at, endedAt: note.at, summary: note.text };
  return { id, sessionId: view.session.id, seq, user: "", blocks: [block], status: "done", startedAt: note.at, endedAt: note.at };
}

/** The ids of the session's turns with each note after the last turn that
 * had begun when it was left. */
function ordered(turns: readonly Turn[], notes: readonly Turn[]): string[] {
  const order = turns.map((turn) => turn.id);
  for (const note of notes) {
    const after = turns.findLastIndex((turn) => turn.startedAt <= note.startedAt);
    const anchor = after < 0 ? undefined : turns[after]?.id;
    // After its anchor and after the notes already placed behind it.
    let at = anchor === undefined ? 0 : order.indexOf(anchor) + 1;
    while (at < order.length && order[at]?.startsWith("note-console-")) at += 1;
    order.splice(at, 0, note.id);
  }
  return order;
}

function drawn(view: SessionView, notes: readonly ConsoleNote[]): SessionView {
  const turns = tableList(view.turns);
  const added = notes.map((note) => noteTurn(view, note, (turns.at(-1)?.seq ?? 0) + note.n / (NOTES_KEPT * 1000)));
  const byId = { ...view.turns.byId };
  const blockTurn = { ...view.blockTurn };
  for (const turn of added) {
    byId[turn.id] = turn;
    for (const block of turn.blocks) blockTurn[block.id] = turn.id;
  }
  return { ...view, turns: { byId, order: ordered(turns, added) }, blockTurn };
}

const DRAWN = new WeakMap<SessionView, { notes: readonly ConsoleNote[]; view: SessionView }>();

/** `view` with the console's notes of its session; `view` itself when there
 * is none. The same object for the same view and notes (a frame is composed
 * several times). */
export function withConsoleNotes(view: SessionView, notes: readonly ConsoleNote[]): SessionView {
  if (notes.length === 0) return view;
  const known = DRAWN.get(view);
  if (known !== undefined && known.notes === notes) return known.view;
  const next = drawn(view, notes);
  DRAWN.set(view, { notes, view: next });
  return next;
}
