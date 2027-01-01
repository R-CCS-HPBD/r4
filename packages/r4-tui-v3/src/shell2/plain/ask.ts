/**
 * An open Ask as plain lines (lane UX-S7): the question, what it is about,
 * the numbered options and how to answer. No box, no colour: a screen
 * reader reads it top to bottom. Pure.
 *
 * TASK ux-s7-04 implements `askLines`; the doc comment is the spec.
 */

import type { Ask } from "../../../../r4-console-core/src/view/index";
import { safeText, stateGlyph } from "../../../../r4-console-core/src/render/index";
import type { PlainGlyphs } from "./types";

/** The answer hint when the Ask has no options. */
export const FREE_ANSWER_HINT = "  type the answer and enter, or /reject";

/**
 * The lines of one Ask, in this order:
 *
 * 1. `"<glyph> <prompt>"`: glyph = `stateGlyph("needsYou", { ascii: glyphs.ascii })`
 *    (`?` in both sets), prompt = `safeText(ask.prompt)`.
 * 2. When `ask.preview` is a non-empty string that is not the prompt over
 *    again: one line `"  <line>"` for each line of
 *    `safeText(ask.preview, true).split("\n")`. (2026-12-30, rubric-18: an
 *    approval whose preview is its prompt printed its title twice.)
 * 3. When `ask.reason` is a non-empty string:
 *    `"  asked because: <safeText(ask.reason)>"`.
 * 4. For each option at index i: `"  <i + 1> <safeText(option.label)>"`.
 * 5. The hint, by the number of options n:
 *    n = 0: `FREE_ANSWER_HINT`;
 *    n = 1: `"  type 1 and enter, or /reject"`;
 *    n > 1: `"  type 1-<n> and enter, or /reject"`.
 *
 * `stateGlyph` and `safeText` come from
 * `../../../../r4-console-core/src/render/index`. No line holds a control
 * character: every text of the Ask goes through `safeText`.
 */
export function askLines(ask: Pick<Ask, "prompt" | "options" | "preview" | "reason">, glyphs: PlainGlyphs = {}): string[] {
  const lines = [`${stateGlyph("needsYou", { ascii: glyphs.ascii })} ${safeText(ask.prompt)}`];
  for (const line of previewLines(ask)) lines.push(`  ${line}`);
  if (ask.reason) lines.push(`  asked because: ${safeText(ask.reason)}`);
  ask.options.forEach((option, index) => lines.push(`  ${index + 1} ${safeText(option.label)}`));
  lines.push(answerHint(ask.options.length));
  return lines;
}

/** The preview's lines; none when it only repeats the prompt. */
function previewLines(ask: Pick<Ask, "prompt" | "preview">): string[] {
  if (!ask.preview) return [];
  const preview = safeText(ask.preview, true);
  return preview.trim() === safeText(ask.prompt).trim() ? [] : preview.split("\n");
}

/** The answer hint for an Ask with `count` options. */
function answerHint(count: number): string {
  if (count === 0) return FREE_ANSWER_HINT;
  if (count === 1) return "  type 1 and enter, or /reject";
  return `  type 1-${count} and enter, or /reject`;
}
