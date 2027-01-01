/**
 * Inline markdown as spans (plan section 2.5, text block): bold, code,
 * emphasis and links become attributes, and their markers are not printed.
 * `wrapSpans` wraps a styled line with the shared prose wrap, so CJK breaks
 * and kinsoku are the ones the classic shell uses.
 */

import { displayWidth, wrapProseLine } from "../lib/markdown-wrap";
import { type Line, type Span, type Style, pad, sliceSpans, span, spansText } from "./spans";

/** `**bold**`, `` `code` ``, `[text](url)`, `*emphasis*`, and a bare
 * `http(s)://` address. An underscore is never emphasis: file and tool
 * names are full of them. */
const INLINE = /\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)|\*([^*\s][^*]*)\*|(https?:\/\/[^\s<>`]*[^\s<>`.,;:!?'")\]])/g;

const GROUP_STYLE: [number, Style][] = [
  [1, "bold"],
  [2, "code"],
  [3, "link"],
  [5, "italic"],
  [6, "link"],
];

/** A link's address without what a label usually leaves out. */
function bareAddress(url: string): string {
  return url.replace(/^[a-z]+:\/\//i, "").replace(/\/$/, "");
}

/** `[text](url)` as `text (url)`: the address is on screen, so it can be
 * read and copied where the terminal has no hyperlinks (parity row G02,
 * 2026-12-24; the label alone was printed). A label that already is the
 * address is printed once. Both parts carry `href` for a client that can
 * make them a hyperlink. */
function linkSpans(label: string, href: string): Span[] {
  const head: Span = { text: label, style: "link", href };
  if (bareAddress(label) === bareAddress(href)) return [head];
  return [head, { text: " (" }, { text: href, style: "dim", href }, { text: ")" }];
}

function styled(match: RegExpMatchArray): Span[] {
  const [group, style] = GROUP_STYLE.find(([index]) => match[index] !== undefined) as [number, Style];
  const text = match[group] as string;
  if (group === 3) return linkSpans(text, match[4] as string);
  return [group === 6 ? { text, style, href: text } : { text, style }];
}

/** The spans of one line of prose. `base` is the style of the plain parts. */
export function parseInline(text: string, base?: Style): Span[] {
  const out: Span[] = [];
  let at = 0;
  for (const match of text.matchAll(INLINE)) {
    const start = match.index as number;
    if (start > at) out.push(span(text.slice(at, start), base));
    out.push(...styled(match));
    at = start + match[0].length;
  }
  if (at < text.length) out.push(span(text.slice(at), base));
  return out;
}

/** The text of a line with its inline markers removed. */
export function plainInline(text: string): string {
  return spansText(parseInline(text));
}

/** Where a wrapped row starts in the unwrapped text, and how many blanks
 * the wrap put before it. A wrap drops the blank it breaks at. */
function locate(plain: string, row: string, at: number, first: boolean): { start: number; lead: number } {
  if (first) return { start: at, lead: 0 };
  const start = plain[at] === " " ? at + 1 : at;
  let lead = 0;
  while (lead < row.length && row[lead] === " " && !plain.startsWith(row.slice(lead), start)) lead += 1;
  return { start, lead };
}

/** The spans wrapped to `width` columns, styles kept across the breaks. */
export function wrapSpans(spans: readonly Span[], width: number): Span[][] {
  const plain = spansText(spans);
  const rows = wrapProseLine(plain, width);
  if (rows.length === 1) return [[...spans]];
  let at = 0;
  return rows.map((row, index) => {
    const { start, lead } = locate(plain, row, at, index === 0);
    at = start + row.length - lead;
    const body = sliceSpans(spans, start, at);
    return lead > 0 ? [pad(lead), ...body] : body;
  });
}

/** Wrapped rows under a hanging prefix: `first` before the first row,
 * blanks of the same width before the others. */
export function wrapUnder(spans: readonly Span[], width: number, first: Span): Line[] {
  const lead = displayWidth(first.text);
  return wrapSpans(spans, Math.max(1, width - lead)).map((row, index) => ({
    spans: [index === 0 ? first : pad(lead), ...row],
  }));
}
