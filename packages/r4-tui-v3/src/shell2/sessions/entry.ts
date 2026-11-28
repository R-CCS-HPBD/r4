/**
 * What every module of the Sessions lane says about one `SessionEntry`:
 * its glyph, its detail words, and the text helpers they share. Pure.
 */

import { type StateKey, SEP, plural, safeText } from "../../../../r4-console-core/src/render/index";
import type { SessionEntry } from "./types";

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
