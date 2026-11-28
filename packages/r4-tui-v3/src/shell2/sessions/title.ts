/**
 * The terminal title as attention state (task s5-06, plan section 2.6:
 * "the terminal title becomes `r4 ? needs you`"). The text and the escape
 * sequence are pure; the writer takes the output function as a parameter
 * and never touches `process.stdout` itself.
 */

import { TITLE_IDLE, TITLE_MAX, TITLE_NEEDS_YOU, TITLE_WORKING } from "./types";

/** The counts over every open session (the core's `Attention`). */
export interface TitleCounts {
  running: number;
  needsYou: number;
}

/** `TITLE_NEEDS_YOU` when `needsYou > 0` (it wins over running work);
 * else `TITLE_WORKING` when `running > 0`; else `TITLE_IDLE`. */
export function titleText(counts: TitleCounts): string {
  if (counts.needsYou > 0) return TITLE_NEEDS_YOU;
  return counts.running > 0 ? TITLE_WORKING : TITLE_IDLE;
}

/**
 * The escape sequence that sets the window title: `ESC ] 0 ; <text> BEL`
 * (`"\x1b]0;" + text + "\x07"`).
 *
 * The text is made safe first: every control character is removed (code
 * points below 0x20, and 0x7f to 0x9f), so a title can never end the
 * sequence early or start another one; then it is cut to `TITLE_MAX` code
 * points (not UTF-16 units: an emoji is never cut in half).
 */
export function titleSequence(text: string): string {
  const clean = [...text].filter((point) => {
    const code = point.codePointAt(0) ?? 0;
    return code >= 0x20 && (code < 0x7f || code > 0x9f);
  });
  return `\x1b]0;${clean.slice(0, TITLE_MAX).join("")}\x07`;
}

export interface TitleWriter {
  /** Set the title. True when the sequence was written. */
  set(text: string): boolean;
  /** Give the title back (the console exits). */
  reset(): void;
}

function tryWrite(write: (data: string) => void, text: string): boolean {
  try {
    write(titleSequence(text));
    return true;
  } catch {
    return false;
  }
}

/**
 * A title writer over `write` (the shell passes a function that writes to
 * the terminal).
 *
 * `set(text)`: writes `titleSequence(text)` and returns true. When `text`
 * is the text of the last successful `set`, nothing is written and the
 * answer is false (the shell calls `set` on every frame). A `write` that
 * throws is swallowed: the answer is false and the text is not remembered,
 * so the next `set` tries again.
 *
 * `reset()`: when a `set` succeeded since the start or the last `reset`,
 * writes `titleSequence("")` once (an empty title: the terminal shows its
 * own) and forgets the remembered text; a `write` that throws is
 * swallowed. Otherwise it writes nothing.
 */
export function createTitleWriter(write: (data: string) => void): TitleWriter {
  let last: string | null = null;
  return {
    set(text: string): boolean {
      if (text === last) return false;
      if (!tryWrite(write, text)) return false;
      last = text;
      return true;
    },
    reset(): void {
      if (last === null) return;
      last = null;
      tryWrite(write, "");
    },
  };
}
