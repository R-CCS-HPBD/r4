/**
 * Rows of styled text: what `renderLines` returns and every row builder
 * makes. A style is a name, not a colour: each client maps it to its own
 * attributes (the TUI to a theme, the web to a class).
 */

import { displayWidth, sliceColumns } from "../lib/markdown-wrap";
import { MARK, type StateKey } from "./glyphs";

/** `diffAdd`, `diffDel`, `diffHunk` (2026-12-24, parity rows G01, G04, G38):
 * the lines of a unified diff. A client without colour still reads them:
 * the `+`, `-` and `@@` that start the line are part of its text. */
export type DiffStyle = "diffAdd" | "diffDel" | "diffHunk";

export type Style = "bold" | "dim" | "italic" | "code" | "link" | "heading" | "user" | "border" | "brand" | DiffStyle | StateKey;

export interface Span {
  text: string;
  style?: Style;
  /** The target of a `link` span. */
  href?: string;
  /** What somebody wrote, in a style the console words its own rows in: the
   * ASCII set leaves it as it is (`ascii.ts`, 2026-12-25). */
  verbatim?: boolean;
}

/** One line of content before it is placed in a region. */
export interface Line {
  spans: Span[];
  /** Set on a code row: the fence language ("" when the fence names none). */
  lang?: string;
}

export type Region = "header" | "thread" | "live" | "dock" | "composer" | "footer";

export interface Row extends Line {
  region: Region;
  /** The block or fold this row starts: the focus target and expand key. */
  id?: string;
  /** Enter on this row opens or closes more detail. */
  expandable?: boolean;
}

export function span(text: string, style?: Style): Span {
  return style ? { text, style } : { text };
}

/** A span of text somebody else wrote (`Span.verbatim`). */
export function quoted(text: string, style?: Style): Span {
  return { ...span(text, style), verbatim: true };
}

/** Joined text with its joints (` · `, ` › `, the minus of `−3`) in spans of
 * their own: the ASCII set replaces them and leaves the words between. */
export function jointed(text: string, style?: Style): Span[] {
  return text.split(/( [·›] |−(?=\d))/u).filter((part) => part !== "").map((part) => span(part, style));
}

/** A line of the given spans; empty spans are left out. */
export function line(...spans: Span[]): Line {
  return { spans: spans.filter((s) => s.text !== "") };
}

export function spansText(spans: readonly Span[]): string {
  return spans.map((s) => s.text).join("");
}

export function spansWidth(spans: readonly Span[]): number {
  return displayWidth(spansText(spans));
}

/** The text of a row without trailing blanks: what a golden file holds. */
export function rowText(row: Line): string {
  return spansText(row.spans).trimEnd();
}

export function linesText(rows: readonly Line[]): string[] {
  return rows.map(rowText);
}

/** The spans cut to `width` columns; a cut ends in `…`. */
export function truncateSpans(spans: readonly Span[], width: number): Span[] {
  if (spansWidth(spans) <= width) return [...spans];
  if (width <= 0) return [];
  const out: Span[] = [];
  let room = width - 1;
  for (const s of spans) {
    const text = sliceColumns(s.text, room);
    if (text !== "") out.push({ ...s, text });
    room -= displayWidth(text);
    if (text !== s.text) break;
  }
  return [...trimmedCut(out), { text: MARK.more, style: "dim" }];
}

/** The cut without blanks or an ellipsis at its end, so the mark that
 * follows never doubles one the text already had. */
function trimmedCut(spans: Span[]): Span[] {
  const last = spans[spans.length - 1];
  if (!last) return spans;
  const text = last.text.replace(/[\s…]+$/u, "");
  const head = spans.slice(0, -1);
  return text === "" ? trimmedCut(head) : [...head, { ...last, text }];
}

export function pad(count: number): Span {
  return { text: " ".repeat(Math.max(0, count)) };
}

/** `left`, a gap, then `right` ending at column `width`. The right side is
 * never cut before the left side; one blank always separates the two. */
export function justify(left: readonly Span[], right: readonly Span[], width: number): Span[] {
  const rightFit = truncateSpans(right, width);
  const rightWidth = spansWidth(rightFit);
  if (rightWidth === 0) return truncateSpans(left, width);
  const leftFit = truncateSpans(left, Math.max(0, width - rightWidth - 1));
  return [...leftFit, pad(width - rightWidth - spansWidth(leftFit)), ...rightFit];
}

/** `count` blanks before the spans. */
export function indent(spans: readonly Span[], count: number): Span[] {
  return count > 0 ? [pad(count), ...spans] : [...spans];
}

/** The part of the spans between two UTF-16 offsets of their joined text. */
export function sliceSpans(spans: readonly Span[], from: number, to: number): Span[] {
  const out: Span[] = [];
  let at = 0;
  for (const s of spans) {
    const start = Math.max(from, at) - at;
    const end = Math.min(to, at + s.text.length) - at;
    if (end > start) out.push({ ...s, text: s.text.slice(start, end) });
    at += s.text.length;
  }
  return out;
}
