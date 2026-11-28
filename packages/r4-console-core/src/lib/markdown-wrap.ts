/**
 * Word-wrap for transcript prose (visibility wave, 2026-10-19).
 *
 * Before this, MarkdownBlock painted every source line as ONE terminal row
 * (height=1, overflow=hidden), so a list item longer than the chat column
 * was hard-clipped at the right edge — the continuation simply vanished
 * from the transcript. Here one source line becomes as many wrapped rows
 * as the column needs; nothing is dropped, and nothing wraps mid-word
 * unless the token itself is wider than the column.
 *
 * Scope: prose lines only. Code-fence and table rows keep their
 * horizontal-clip contract (MarkdownBlock routes around them).
 */

/** Unordered (`- `) / ordered (`1. ` or `1) `) bullet prefixes. */
const LIST_MARKER = /^(\s*(?:[-*+]|\d+[.)]) )/;
/** Blockquote prefixes (`>`, `> `, nested `> > `). */
const QUOTE_MARKER = /^(\s*>[ >]*)/;

/** Spaces aligning wrapped continuation rows under the list/quote text.
 * A marker eating half the column is degenerate — fall back to no indent. */
function hangingPad(line: string, width: number): string {
  const marker = LIST_MARKER.exec(line)?.[1] ?? QUOTE_MARKER.exec(line)?.[1] ?? null;
  if (!marker || marker.length >= Math.floor(width / 2)) return "";
  return " ".repeat(marker.length);
}

/** Columns a string paints in the terminal (wide CJK / full-width = 2).
 * Stabilization 2026-10-21 (wip-eval#2): the wrap used to count UTF-16
 * code units, so Japanese rows came out twice the column width and their
 * tails were clipped away. */
export function displayWidth(text: string): number {
  return HOST_WIDTH ? HOST_WIDTH(text) : pureDisplayWidth(text);
}

// UX-C1 (2026-11-24): the core has no bun import, so the host's width
// function is read through globalThis. Under bun (the TUI) this is still
// Bun.stringWidth, as before the move; a browser gets pureDisplayWidth.
type WidthHost = { Bun?: { stringWidth?: (text: string) => number } };
const HOST_WIDTH = (globalThis as WidthHost).Bun?.stringWidth;

/** Terminal escapes paint nothing: a CSI sequence (SGR colours, cursor and
 * erase codes) and an OSC string (an OSC 8 hyperlink) ended by BEL or ST. */
const ANSI_ESCAPE = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;
/** A grapheme made only of marks, format and control characters paints nothing. */
const ZERO_WIDTH = /^[\p{Mn}\p{Me}\p{Cf}\p{Cc}]+$/u;
/** East Asian wide and full-width ranges, plus characters that default to
 * emoji presentation and any grapheme forced to it by U+FE0F. Written as
 * escapes since 2026-11-24 (review of UX-C1), when the vertical forms, the
 * small forms, Hangul Jamo Extended-A, Tangut, Khitan, the Kana supplements and the
 * enclosed ideographs were added. */
const WIDE_RANGES = [
  "\\u1100-\\u115F\\u2329\\u232A\\u2E80-\\u303E\\u3041-\\u3247\\u3250-\\u33FF\\u3400-\\u4DBF\\u4E00-\\u9FFF",
  "\\uA000-\\uA4CF\\uA960-\\uA97C\\uAC00-\\uD7A3\\uF900-\\uFAFF\\uFE10-\\uFE19\\uFE30-\\uFE6B",
  "\\uFF00-\\uFF60\\uFFE0-\\uFFE6\\uFE0F",
  "\\u{16FE0}-\\u{18D08}\\u{1B000}-\\u{1B2FF}\\u{1F200}-\\u{1F2FF}\\u{20000}-\\u{3FFFD}",
].join("");
const WIDE = new RegExp(`[${WIDE_RANGES}]|\\p{Emoji_Presentation}`, "u");

/** Half a flag: a regional indicator alone is one column, a pair is a flag. */
const LONE_REGIONAL_INDICATOR = /^[\u{1F1E6}-\u{1F1FF}]$/u;

function graphemeWidth(grapheme: string): number {
  if (ZERO_WIDTH.test(grapheme)) return 0;
  if (LONE_REGIONAL_INDICATOR.test(grapheme)) return 1;
  return WIDE.test(grapheme) ? 2 : 1;
}

/** displayWidth without a host function: terminal escapes paint nothing, a
 * grapheme paints 0, 1 or 2 columns. tests/view/display-width.test.ts holds
 * it equal to Bun.stringWidth on the supported repertoire (README, "Moved
 * libs"): the glyphs the console prints, Latin and CJK text, emoji. */
export function pureDisplayWidth(text: string): number {
  let width = 0;
  for (const grapheme of graphemes(text.replace(ANSI_ESCAPE, ""))) width += graphemeWidth(grapheme);
  return width;
}

const GRAPHEMES = new Intl.Segmenter("ja", { granularity: "grapheme" });

function graphemes(text: string): string[] {
  return Array.from(GRAPHEMES.segment(text), (s) => s.segment);
}

/** Longest prefix of `text` painting at most `cols` columns (a wide
 * grapheme that would straddle the limit is left out). */
export function sliceColumns(text: string, cols: number): string {
  let used = 0;
  let out = "";
  for (const ch of graphemes(text)) {
    used += displayWidth(ch);
    if (used > cols) break;
    out += ch;
  }
  return out;
}

/** Kinsoku: never start a row with closing punctuation / prolonged sound
 * mark, never end one with opening brackets. */
const NO_ROW_START = new Set(Array.from("、。，．・：；？！ー…」』）〕］｝〉》】）"));
const NO_ROW_END = new Set(Array.from("「『（〔［｛〈《【"));

/** May a row end before chars[i]? At a space (the space is dropped), or
 * between two graphemes where either side is wide — CJK prose has no
 * spaces, so wide-character boundaries are its break opportunities. */
function canBreakBefore(chars: string[], widths: number[], i: number): boolean {
  const prev = chars[i - 1];
  const cur = chars[i];
  if (cur === " ") return true;
  if (prev === " " || NO_ROW_START.has(cur) || NO_ROW_END.has(prev)) return false;
  return widths[i - 1] >= 2 || widths[i] >= 2;
}

/** End index of the row starting at `start`: the last break opportunity
 * within `max` columns (never `start`), or a hard cut when the head is one
 * unbroken token. Scans one row only, so a wrap stays linear in the line. */
function cutIndex(chars: string[], widths: number[], start: number, max: number): number {
  let cols = 0;
  let lastBreak = start;
  for (let i = start; i < chars.length; i++) {
    if (i > start && canBreakBefore(chars, widths, i)) lastBreak = i;
    cols += widths[i];
    if (cols > max) return lastBreak > start ? lastBreak : Math.max(start + 1, i);
  }
  return chars.length;
}

function sumWidths(widths: number[], from: number, to: number): number {
  let total = 0;
  for (let i = from; i < to; i++) total += widths[i];
  return total;
}

/**
 * Wrap ONE prose source line into terminal rows each <= `width` display
 * columns. Short lines and widths too small to wrap meaningfully pass
 * through as-is (one row), so callers can apply this unconditionally.
 * Linear in the line (c3-tui 2026-10-21): re-measuring the whole rest per
 * row made one 580 KB unbroken paste take 11 s to wrap.
 */
export function wrapProseLine(line: string, width: number): string[] {
  if (width < 8 || displayWidth(line) <= width) return [line];
  const pad = hangingPad(line, width);
  const rows: string[] = [];
  const chars = graphemes(line);
  const widths = chars.map(displayWidth);
  let remaining = sumWidths(widths, 0, chars.length);
  let start = 0;
  let max = width;
  while (remaining > max) {
    const cut = cutIndex(chars, widths, start, max);
    rows.push((rows.length > 0 ? pad : "") + chars.slice(start, cut).join(""));
    const next = chars[cut] === " " ? cut + 1 : cut;
    remaining -= sumWidths(widths, start, next);
    start = next;
    max = width - pad.length;
  }
  rows.push((rows.length > 0 ? pad : "") + chars.slice(start).join(""));
  return rows;
}
