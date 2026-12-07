/**
 * The rewind card (2026-12-04, gap C5: the classic `/rewind` picker and
 * Esc Esc on an empty composer). A local Ask: it is never in the view and
 * never sent to the bridge as an Ask; picking a prompt calls the shell's
 * `rewindTo` port, and the prompt's text goes back into the composer. Pure.
 *
 * | Field | Value |
 * |---|---|
 * | `id` | `REWIND_ID` |
 * | `kind` | `question`, `allowNote` false |
 * | `prompt` | `REWIND_PROMPT` |
 * | `options` | the newest `REWIND_MAX` user prompts, newest first: id the turn id, label the prompt on one line |
 */

import type { UserTurn } from "../../../../r4-console-core/src/view/index";
import type { Ask } from "./types";

export const REWIND_ID = "rewind:local";
export const REWIND_PROMPT = "Rewind to which prompt? Its reply and everything after it are dropped; the prompt comes back to the composer.";
/** Digits 1 … 9 pick an option: no more than that. */
export const REWIND_MAX = 9;
export const REWIND_NONE = "no prompt to rewind to";
export const REWIND_UNSUPPORTED = "rewind is not available in this console";
const LABEL_MAX = 72;

export function isRewind(id: string | undefined): boolean {
  return id === REWIND_ID;
}

function label(text: string): string {
  const line = text.replace(/\s+/gu, " ").trim();
  return line.length > LABEL_MAX ? `${line.slice(0, LABEL_MAX - 1)}…` : line;
}

/** The card for `turns` (oldest first, as `userTurns` gives them);
 * undefined when there is none. */
export function rewindAsk(turns: readonly UserTurn[], sessionId: string, at: number): Ask | undefined {
  if (turns.length === 0) return undefined;
  const options = turns
    .slice(-REWIND_MAX)
    .reverse()
    .map((turn) => ({ id: turn.id, label: label(turn.text) }));
  return { id: REWIND_ID, sessionId, kind: "question", prompt: REWIND_PROMPT, options, allowNote: false, state: "open", openedAt: at };
}
