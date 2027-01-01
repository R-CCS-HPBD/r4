/**
 * The row cap of one long text (2026-12-24, next-shell parity, audit
 * `chat.md` section C item 12). A pasted block of thousands of lines was
 * wrapped whole on every frame (measured on the base commit, 80 columns:
 * 82 ms a frame for 2,000 lines, 371 ms for 10,000), and the shell renders
 * the Thread more than once a frame. The classic shell caps a block at 400
 * rows with a head and a tail (`packages/r4-tui-v3/src/lib/render-window.ts`);
 * this is the same rule on source lines, which is what the wrap costs.
 *
 * Folded (level 0): a text of at most `cap` lines is drawn whole; a longer
 * one as its first `head` lines, `… N more lines`, its last `tail` lines.
 * Open (level 1): the first `open` lines. Whole (level 2): the first
 * `HARD_LINES`. Nothing is lost: `copy text` takes the whole text.
 */

export interface LineCaps {
  cap: number;
  head: number;
  tail: number;
  /** Lines drawn at level 1. */
  open: number;
}

/** An answer's text block (the classic RENDER_ROW_CAP, head and tail). */
export const TEXT_CAPS: LineCaps = { cap: 400, head: 120, tail: 40, open: 1000 };
/** The user line: a paste is a quote of what was sent, not the answer. */
export const USER_CAPS: LineCaps = { cap: 20, head: 12, tail: 3, open: 1000 };
/** No level draws more lines of one text than this. */
export const HARD_LINES = 4000;

export interface LineWindow {
  head: string[];
  /** Lines between head and tail that are not drawn. */
  hidden: number;
  tail: string[];
}

function firstLines(sources: string[], count: number): LineWindow {
  const head = sources.length > count ? sources.slice(0, count) : sources;
  return { head, hidden: sources.length - head.length, tail: [] };
}

/** The lines of a text to draw at an expand level. */
export function windowLines(sources: string[], level: number, caps: LineCaps): LineWindow {
  if (level >= 2) return firstLines(sources, HARD_LINES);
  if (level === 1) return firstLines(sources, caps.open);
  if (sources.length <= caps.cap) return { head: sources, hidden: 0, tail: [] };
  return {
    head: sources.slice(0, caps.head),
    hidden: sources.length - caps.head - caps.tail,
    tail: sources.slice(sources.length - caps.tail),
  };
}

/** Does a text of this many lines have more to show than its folded form? */
export function isCapped(lineCount: number, caps: LineCaps): boolean {
  return lineCount > caps.cap;
}

/** `… 1,840 more lines`. */
export function moreLinesText(hidden: number): string {
  return `… ${hidden.toLocaleString("en-US")} more ${hidden === 1 ? "line" : "lines"}`;
}

/** How many lines a text has, without splitting it. */
export function countLines(text: string): number {
  let lines = 1;
  for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) lines += 1;
  return lines;
}
