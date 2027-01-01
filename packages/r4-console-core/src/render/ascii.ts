/**
 * The ASCII set for every mark and line the console draws (2026-12-25).
 * `--ascii` used to change the state glyphs only: the marks, the separators,
 * the arrows and the box lines stayed, and a terminal without those glyphs
 * drew boxes for them.
 *
 * `asciiRow` is one pass over a drawn row, so no builder has two spellings.
 * Every replacement is one column wide: a row keeps its layout. What it
 * changes depends on whose text a span holds:
 *
 * - a dim, border, brand or state span is the console's own wording: every
 *   mark in it is replaced;
 * - a plain, bold, heading or user span may be what somebody wrote: it is
 *   replaced only when it holds nothing but marks and blanks (`▤ `, ` · `);
 * - code, links, and a span marked `verbatim` (a quote, a thought, the
 *   reason of an approval) are never touched: what is approved must read as
 *   it will run.
 *
 * The header, the live line and the footer hold no prose: there every span
 * but code is the console's.
 *
 * One meaning per sign (UX review 2026-12-30, tui-next-rubric-19): `^` is
 * Ctrl in every key hint (`^K sessions`), so a hint that names the arrow
 * keys spells them (`arrowKeys`: `up to edit`, `up/down enter`) before the
 * row is laid out, and `^` `v` are left for "more above", "more below".
 * `~` is the ellipsis only; the interruption mark is `/`. The hook that
 * ends a turn is `L`: the backquote it had is a quote character.
 */

import type { Row, Span, Style } from "./spans";

/** Mark → one ASCII column. The state glyphs are those of
 * `STATE_GLYPHS_ASCII`: a sentence may hold one (`✗ bridge down`). */
export const ASCII_MARKS: Readonly<Record<string, string>> = {
  "›": ">",
  "·": "-",
  "∴": ":",
  "⤷": "-",
  "▶": ">",
  "▤": "=",
  "☑": ":",
  "▌": "|",
  "┄": "/",
  "…": "~",
  "←": "<",
  "→": ">",
  "↑": "^",
  "↓": "v",
  "↪": "\\",
  "⇢": ">",
  "▸": ">",
  "▼": "v",
  "•": "*",
  "↻": "@",
  "▣": "=",
  "—": "-",
  "–": "-",
  "−": "-",
  "≥": ">",
  "✓": "+",
  "✗": "x",
  "⊘": "!",
  "■": "#",
  "◦": "o",
  "●": "*",
  "─": "-",
  "│": "|",
  "┌": "+",
  "┐": "+",
  "└": "+",
  "┘": "+",
  "├": "+",
  "┤": "+",
  "┬": "+",
  "┴": "+",
  "┼": "+",
};

const ANY = new RegExp(`[${Object.keys(ASCII_MARKS).join("")}]`, "gu");
const ONLY = new RegExp(`^[\\s${Object.keys(ASCII_MARKS).join("")}]+$`, "u");
/** The removed lines a diff counts: `−3` beside `+12`. */
const REMOVED = /^−\d+$/u;

/** The hook that ends a turn (`└ ✓ 41s`), not a corner of a box: as `+` it
 * read `+ + 41s`, and as a backquote it was a quote character. */
const TURN_END = /└(?![─┴])/gu;
export const ASCII_TURN_END = "L";

/** The arrow keys a hint names: `↑`, `↑↓`. In the ASCII set they are
 * spelled (`up`, `up/down`), because `^` there is Ctrl. A builder calls
 * this before it lays the row out, so the row is fitted with the words. */
const ARROW_KEY_WORDS: Readonly<Record<string, string>> = { "↑": "up", "↓": "down", "←": "left", "→": "right" };

export function arrowKeys(arrows: string, ascii: boolean | undefined): string {
  if (!ascii) return arrows;
  return [...arrows].map((arrow) => ARROW_KEY_WORDS[arrow] ?? arrow).join("/");
}

/** `text` with every mark replaced. For the console's own wording only. */
export function asciiText(text: string): string {
  return text.replace(TURN_END, ASCII_TURN_END).replace(ANY, (mark) => ASCII_MARKS[mark] as string);
}

const WRITTEN: ReadonlySet<Style | undefined> = new Set<Style | undefined>([undefined, "bold", "italic", "heading", "user", "diffAdd", "diffDel", "diffHunk"]);
const FRAME: ReadonlySet<Row["region"] | undefined> = new Set<Row["region"] | undefined>(["header", "live", "footer"]);

function isOurs(span: Span, region: Row["region"] | undefined): boolean {
  return FRAME.has(region) || !WRITTEN.has(span.style) || ONLY.test(span.text) || REMOVED.test(span.text);
}

function asciiSpan(span: Span, region: Row["region"] | undefined): Span {
  if (span.verbatim || span.style === "code" || span.style === "link" || !isOurs(span, region)) return span;
  const text = asciiText(span.text);
  return text === span.text ? span : { ...span, text };
}

/** A drawn row in the ASCII set. Twice gives the same row as once. */
export function asciiRow<T extends { spans: Span[]; region?: Row["region"] }>(row: T): T {
  return { ...row, spans: row.spans.map((span) => asciiSpan(span, row.region)) };
}
