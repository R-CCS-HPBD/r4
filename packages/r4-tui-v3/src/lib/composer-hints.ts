/**
 * The key-hint row above the message box (UX review 2026-12-30, decision
 * D8: every key hint names keys that work on that screen).
 *
 * The row was one fixed string ("… newline · Ctrl+R search · Ctrl+S stash ·
 * Esc Esc rewind · Ctrl+O verbose · F12 help"), cut at the right edge: at 80
 * columns "F12 help" was the first thing lost, and while a reply streamed it
 * still said "Esc Esc rewind" one row above "press Esc Esc to stop".
 *
 * Now the parts depend on what the message box can do at this moment, the
 * way to help comes first, and only whole parts are shown: a part that does
 * not fit is left out, never cut.
 */

import { displayWidth } from "./markdown-wrap";

/** What the message box is doing. `card`: an approval, plan or question
 * card waits for its own keys. */
export type ComposerHintState = "idle" | "draft" | "streaming" | "card" | "shell";

export interface ComposerHintInput {
  state: ComposerHintState;
  /** The keys that add a line here ("Shift/Alt+Enter" or "Alt+Enter/Ctrl+J"). */
  newlineKeys: string;
  /** The keys that stop a reply ("Esc Esc" by default, lib/esc-interrupt). */
  stopKeys: string;
  /** Lines of the draft, when it has more than one. */
  draftLines?: number;
}

/** The way to help: first in every state, so it is the last part lost. */
export const HELP_HINT = "F12 help";

const SEPARATOR = " · ";

const PARTS: Record<ComposerHintState, (input: ComposerHintInput) => string[]> = {
  idle: (input) => [
    "/ commands",
    "Esc Esc rewind",
    `${input.newlineKeys} newline`,
    "Ctrl+R search",
    "Ctrl+S stash",
    "Ctrl+O details",
  ],
  draft: (input) =>
    (input.draftLines ?? 1) > 1
      ? [`${input.draftLines}-line draft`, "Enter sends all", `${input.newlineKeys} adds a line`, "Ctrl+E editor", "Esc clear"]
      : ["Enter send", "Esc clear", `${input.newlineKeys} newline`, "Ctrl+S stash"],
  streaming: (input) => [`${input.stopKeys} stop`, "Enter queues your next message"],
  card: () => ["answer the card above"],
  shell: () => ["Enter run", "Esc leave shell mode"],
};

/** The hints of one state, most important first. Esc has one meaning per
 * state: rewind when idle, clear with a draft, stop while a reply runs;
 * a waiting card names its own keys. */
export function composerHintParts(input: ComposerHintInput): string[] {
  return [HELP_HINT, ...PARTS[input.state](input)];
}

/** The parts that fit `width` cells, in order, joined; a part that does not
 * fit is skipped whole (a later, shorter one may still fit). The first
 * part is always shown. */
export function composerHintLine(parts: readonly string[], width: number): string {
  const shown: string[] = [];
  let used = 0;
  for (const part of parts) {
    const cost = displayWidth(part) + (shown.length > 0 ? displayWidth(SEPARATOR) : 0);
    if (shown.length > 0 && used + cost > width) continue;
    shown.push(part);
    used += cost;
  }
  return shown.join(SEPARATOR);
}
