/**
 * The one line a key gets that answers nothing (UX review 2026-12-30,
 * decision D1: "an unassigned key gives a visible one-line hint naming the
 * keys that answer; it is never silently swallowed"). Pure. The words are
 * the footer's (`../keys-vocab.ts`), so the hint and the footer agree.
 */

import { KEY, choiceKeys } from "../keys-vocab";
import { isRewind } from "./rewind";
import { type Ask, noteAllowed } from "./types";

/** Ctrl+G is the way from a card to the composer (or to the next card). */
export const LEAVE_KEY = "^G leaves the card";
/** Stage `confirm`. */
export const CONFIRM_HINT = `enter confirms · esc goes back · ${LEAVE_KEY}`;
/** Tab on a standing grant: a note goes with one answer, not with a rule. */
export const STANDING_NOTE_HINT = "a note goes with a single answer: choose once or no, then tab";
/** Enter on an empty note. */
export const NOTE_EMPTY_HINT = "nothing sent: type the note first · esc goes back to the choices";
export const ANSWER_EMPTY_HINT = "nothing sent: type the answer first";
/** A key inside the guard that types nothing (Enter, Esc, Tab). */
export const GUARD_HINT = "the card just appeared: that key was not taken as an answer";

/** The first of `variants` (widest first) that fits `width` columns less
 * the toast's margin; the last when none does, or the first with no width. */
function fitting(variants: readonly string[], width?: number): string {
  if (width === undefined) return variants[0] as string;
  return variants.find((text) => [...text].length <= width - 2) ?? (variants[variants.length - 1] as string);
}

/** Enter (or a digit at typing speed) after a refused letter
 * (`refused.ts`): what answers instead. The composer is closed under a
 * focused card, so the line also says the text went nowhere.
 * `that was not an answer: 1-3 or ↑↓ then enter`; on the question of a
 * standing grant, Esc goes back to the choices. */
export function refusedHint(ask: Pick<Ask, "options">, confirm: boolean, width?: number): string {
  if (confirm) {
    return fitting(
      ["that was not an answer (the text was not kept): esc goes back, or wait a moment, then enter confirms", "that was not an answer: esc goes back, or wait a moment", "not an answer: esc goes back"],
      width,
    );
  }
  const count = ask.options.length;
  const keys = count <= 1 ? "1" : `1-${Math.min(count, 9)} or ↑↓ then enter`;
  return fitting([`that was not an answer (the text was not kept): ${keys}`, `that was not an answer: ${keys}`, `not an answer: ${keys}`, keys], width);
}

const ESCAPE_KEY: Readonly<Record<string, string>> = { plan: KEY.revise, question: KEY.dismiss };

/** What Esc asks for on the choices of `ask`, in the footer's words: an
 * approval is rejected, a plan revised, a question dismissed; the rewind
 * card just closes. The footer (`render.ts`) and the hint use this one. */
export function escapeKey(ask: Pick<Ask, "kind"> & { id?: string }): string {
  if (isRewind(ask.id)) return KEY.close;
  return Object.hasOwn(ESCAPE_KEY, ask.kind) ? (ESCAPE_KEY[ask.kind] as string) : KEY.reject;
}

/** `answer with 1-3 or ↑↓ enter · tab note · esc reject · ^G leaves the card` */
export function chooseHint(ask: Ask): string {
  const parts = [`answer with ${choiceKeys(ask.options.length)}`];
  if (noteAllowed(ask)) parts.push("tab note");
  parts.push(escapeKey(ask), LEAVE_KEY);
  return parts.join(" · ");
}
