/**
 * Keys after a refused letter (UX review 2026-12-30, decision D1; the
 * verifier's finding of 2027-01-01): on a focused card a letter answers
 * nothing, but the Enter that ended the sentence (`please wait` + Enter)
 * answered the preselected `1 Yes, once`. Pure.
 *
 * After a typed character that answered nothing:
 * - Enter answers nothing until the person makes an explicit choice (an
 *   arrow, a digit, Tab or Esc) or `REFUSED_MS` pass with no key;
 * - a digit at typing speed (less than `BURST_MS` after the refused key)
 *   is part of the sentence (`wait 1 minute`), not option 1.
 * A key refused here counts as a key: the wait starts again. So does every
 * key that chooses nothing (Backspace, a side arrow, PgUp, a chord of the
 * shell): only a choice ends the wait.
 *
 * The rule holds where Enter would allow something: on the choices, and on
 * the question of a standing grant (`confirm` with `pending`). On `reject?`
 * and `revise?` Enter only refuses, as the card says, and is left alone.
 */

import { BURST_MS } from "./guard";

/** Enter answers again this long after the last refused key. */
export const REFUSED_MS = 3000;

const DIGIT = /^[0-9]$/u;

/** Does the key `chord` at `at` answer nothing because of what was typed
 * before it? `refusedAt`: when the last refused key was pressed;
 * undefined: none since the last explicit choice. */
export function refusedKey(refusedAt: number | undefined, chord: string, at: number): boolean {
  if (refusedAt === undefined) return false;
  if (chord === "enter") return at - refusedAt < REFUSED_MS;
  return DIGIT.test(chord) && at - refusedAt < BURST_MS;
}

/** One key the card dealt with. */
export interface RefusedKey {
  /** The character the key types; "" for a key that types none. */
  typed: string;
  /** The key answered nothing and got a hint. */
  hinted: boolean;
  /** The card used the key (false: a chord of the shell, a scroll key). */
  used: boolean;
}

/** `refusedAt` after a key at `at`, `before` being its value until then: a
 * typed character that got the hint starts the wait; a choice (a digit, an
 * arrow, Tab, Esc, an Enter that was let through) ends it; a key that
 * chose nothing and typed nothing starts no wait, but renews one. */
export function refusedAfter(before: number | undefined, key: RefusedKey, at: number): number | undefined {
  if (key.used && !key.hinted) return undefined;
  return before !== undefined || (key.hinted && key.typed !== "") ? at : undefined;
}
