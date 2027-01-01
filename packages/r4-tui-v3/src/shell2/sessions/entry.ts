/**
 * What every module of the Sessions lane says about one `SessionEntry`:
 * its glyph, its detail words, and the text helpers they share. Pure.
 */

import { type StateKey, SEP, formatRelative, plural, safeText } from "../../../../r4-console-core/src/render/index";
import { REMOTE_ONLY, type SessionEntry } from "./types";

const STATE_KEYS: Readonly<Record<string, StateKey>> = {
  completed: "done",
  error: "failed",
  stopped: "stopped",
};

/** The glyph of a session that is not open: `completed` ✓, `error` ✗,
 * `stopped` ■; every other state (`ongoing`, "", an unknown word) ◦. */
export function entryStateKey(entry: Pick<SessionEntry, "state">): StateKey {
  return Object.hasOwn(STATE_KEYS, entry.state) ? (STATE_KEYS[entry.state] as StateKey) : "waiting";
}

const STATE_WORDS: Readonly<Record<string, string>> = { error: "failed", stopped: "stopped" };

/** `5 turns`, `failed · 2 turns`, `stopped`; "" when there is nothing to
 * say. The state word comes first; a count of 0 is left out. */
export function entryDetail(entry: Pick<SessionEntry, "state" | "turns">): string {
  const word = Object.hasOwn(STATE_WORDS, entry.state) ? (STATE_WORDS[entry.state] as string) : "";
  const turns = entry.turns > 0 ? plural(entry.turns, "turn", "turns") : "";
  return [word, turns].filter((part) => part !== "").join(SEP);
}

/** A session that is not open here and that the server says runs on a
 * venue: `ongoing` on anything but this machine. A local `ongoing` row is
 * a conversation that was not ended, not work in progress. */
export function isRemoteRunning(entry: Pick<SessionEntry, "state" | "venue">): boolean {
  return entry.state === "ongoing" && entry.venue !== "" && entry.venue !== "local";
}

/** Text from the wire as one display-safe line: control characters made
 * visible or removed (the core's `safeText`), every run of white space one
 * blank, no blank at either end. */
export function oneLine(text: string): string {
  return safeText(text).replace(/\s+/gu, " ").trim();
}

/** At most `max` code points of `text`. */
export function clip(text: string, max: number): string {
  const points = [...text];
  return points.length <= max ? text : points.slice(0, Math.max(0, max)).join("");
}

/** The session is only in the server's journal (IC-25). */
export function isRemoteOnly(entry: Pick<SessionEntry, "sync"> | undefined): boolean {
  return entry?.sync === REMOTE_ONLY;
}

/** The session runs, or ran, on a venue of the server. */
export function onServer(entry: Pick<SessionEntry, "venue"> | undefined): boolean {
  return entry !== undefined && entry.venue !== "" && entry.venue !== "local";
}

export interface FactsOptions {
  now: number;
  tzOffsetMin?: number;
}

/**
 * What is known of one session, for the detail line of the selected row
 * (audit compute IC-19, 2026-12-24; the classic pane's footer line): its
 * id's first 8 characters, model, venue, state, sync word, turns, when it
 * was made. A part the entry does not carry is left out; `pinned` and
 * `archived` are said in words (the core's tables have no mark for them).
 */
export function entryFacts(entry: SessionEntry, opts: FactsOptions): string[] {
  const made = entry.createdAt === undefined ? "" : formatRelative(entry.createdAt, opts.now, opts.tzOffsetMin ?? 0);
  return [
    entry.id.slice(0, 8),
    oneLine(entry.model),
    oneLine(entry.venue),
    entry.state,
    entry.sync ?? "",
    entry.turns > 0 ? plural(entry.turns, "turn", "turns") : "",
    made === "" ? "" : `created ${made}`,
    ...flagWords(entry),
  ].filter((part) => part !== "");
}

/** What the row's marks would say, in words. */
function flagWords(entry: SessionEntry): string[] {
  const child = entry.child && entry.parent ? `sub-agent of ${entry.parent.slice(0, 8)}` : "";
  return [entry.pinned ? "pinned" : "", entry.archived ? "archived" : "", child];
}

/** Parts joined with the core's separator into lines no wider than
 * `width` (by code points: the parts are ids, words and counts); a part is
 * never split, so a lone part wider than the row stands on its own line. */
export function wrapParts(parts: readonly string[], width: number): string[] {
  const lines: string[] = [];
  for (const part of parts) {
    const last = lines.at(-1);
    if (last !== undefined && [...last].length + SEP.length + [...part].length <= width) lines[lines.length - 1] = `${last}${SEP}${part}`;
    else lines.push(part);
  }
  return lines;
}
