/**
 * Block markdown as lines of spans (plan section 2.5, text block): headings
 * bold without `#`, lists with `•`, tables in a grid, code under a bar.
 *
 * Prose wraps at `prose` columns. Code and tables may use `full` columns.
 * Code is never clipped: a long line continues on the next row after `↪`.
 */

import { type TableBlock, fitCell, splitTableSegments, tableColumnWidths } from "../lib/markdown-tables";
import { sliceColumns } from "../lib/markdown-wrap";
import { diffLineStyle, isDiffShaped } from "./diff";
import { MARK } from "./glyphs";
import { parseInline, plainInline, wrapSpans, wrapUnder } from "./inline";
import { type Line, type Span, type Style, span, truncateSpans } from "./spans";

export interface MarkdownWidths {
  /** Columns for prose (the Thread's width since 2026-12-14; the plan
   * capped it at 100). */
  prose: number;
  /** Columns for code and tables. */
  full: number;
}

interface CodeSegment {
  code: true;
  lang: string;
  lines: string[];
}
type Segment = CodeSegment | { code: false; lines: string[] };

interface FenceState {
  out: Segment[];
  text: string[];
  open: CodeSegment | null;
  marker: string;
}

const FENCE = /^\s*(```|~~~)\s*([\w+#.-]*)/;

function flushText(state: FenceState): void {
  if (state.text.length > 0) state.out.push({ code: false, lines: state.text });
  state.text = [];
}

function feedCode(state: FenceState, open: CodeSegment, source: string): void {
  if (source.trim() !== state.marker) {
    open.lines.push(source);
    return;
  }
  state.out.push(open);
  state.open = null;
}

function feed(state: FenceState, source: string): void {
  if (state.open) return feedCode(state, state.open, source);
  const fence = FENCE.exec(source);
  if (!fence) {
    state.text.push(source);
    return;
  }
  flushText(state);
  state.marker = fence[1] as string;
  state.open = { code: true, lang: fence[2] as string, lines: [] };
}

/** Text and fenced code in order. A fence still open at the end (a stream
 * in progress) is code up to the last line. */
export function fenceSegments(lines: string[]): Segment[] {
  const state: FenceState = { out: [], text: [], open: null, marker: "" };
  for (const source of lines) feed(state, source);
  flushText(state);
  if (state.open) state.out.push(state.open);
  return state.out;
}

/** At least one character: a column too narrow for a wide glyph still moves on. */
function takeColumns(text: string, cols: number): string {
  return sliceColumns(text, cols) || (Array.from(text)[0] ?? "");
}

/** `text` cut into rows of `first`, then `rest`, columns. Nothing is dropped. */
export function softWrap(text: string, first: number, rest: number): string[] {
  const out: string[] = [];
  let left = text;
  let cols = Math.max(1, first);
  do {
    const head = takeColumns(left, cols);
    out.push(head);
    left = left.slice(head.length);
    cols = Math.max(1, rest);
  } while (left !== "");
  return out;
}

/** One source line of code under the bar; continuation rows carry `↪`. */
export function barLines(source: string, width: number, style: Style, lang = ""): Line[] {
  const text = source.replaceAll("\t", "    ");
  return softWrap(text, width - 2, width - 4).map((chunk, index) => ({
    spans: [
      span(`${MARK.bar} `, "border"),
      ...(index > 0 ? [span(`${MARK.softWrap} `, "dim")] : []),
      span(chunk, style),
    ],
    lang,
  }));
}

/** Fence languages drawn as a diff (parity row G38, 2026-12-24). */
const DIFF_LANGS = new Set(["diff", "patch", "udiff"]);

/** The style of one code line: a `diff` fence, and a fence without a
 * language whose text is a unified diff, are drawn in diff styles. Any
 * other fence is `code`: a client tokenises it by `Line.lang`. */
function codeStyler(segment: CodeSegment): (source: string) => Style {
  const diff = DIFF_LANGS.has(segment.lang.toLowerCase()) || (segment.lang === "" && isDiffShaped(segment.lines.join("\n")));
  return diff ? (source) => diffLineStyle(source) ?? "code" : () => "code";
}

function codeLines(segment: CodeSegment, width: number): Line[] {
  const label: Line[] = segment.lang ? [{ spans: [span(segment.lang, "dim")], lang: segment.lang }] : [];
  const styleOf = codeStyler(segment);
  return [...label, ...segment.lines.flatMap((source) => barLines(source, width, styleOf(source), segment.lang))];
}

function gridRule(widths: number[], left: string, mid: string, right: string): Line {
  return { spans: [span(left + widths.map((w) => "─".repeat(w + 2)).join(mid) + right, "border")] };
}

function gridRow(cells: string[], widths: number[], style: "bold" | undefined, full: number): Line {
  const spans: Span[] = [span("│ ", "border")];
  widths.forEach((width, index) => {
    if (index > 0) spans.push(span(" │ ", "border"));
    spans.push(span(fitCell(cells[index] ?? "", width), style));
  });
  spans.push(span(" │", "border"));
  return { spans: truncateSpans(spans, full) };
}

function tableLines(source: TableBlock, full: number): Line[] {
  const table: TableBlock = {
    header: source.header.map(plainInline),
    rows: source.rows.map((row) => row.map(plainInline)),
  };
  const widths = tableColumnWidths(table, 28, full);
  return [
    gridRule(widths, "┌", "┬", "┐"),
    gridRow(table.header, widths, "bold", full),
    gridRule(widths, "├", "┼", "┤"),
    ...table.rows.map((row) => gridRow(row, widths, undefined, full)),
    gridRule(widths, "└", "┴", "┘"),
  ].map((row) => ({ spans: truncateSpans(row.spans, full) }));
}

type ProseRule = [RegExp, (match: RegExpExecArray, width: number) => Line[]];

const PROSE_RULES: ProseRule[] = [
  [/^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/, (_m, width) => [{ spans: [span("─".repeat(Math.min(width, 40)), "border")] }]],
  [/^\s{0,3}#{1,6}\s+(.*?)[\s#]*$/, (m, width) => wrapSpans(parseInline(m[1] as string, "heading"), width).map((spans) => ({ spans }))],
  [/^(\s*)[-*+]\s+(.*)$/, (m, width) => wrapUnder(parseInline(m[2] as string), width, span(`${m[1]}${MARK.bullet} `))],
  [/^(\s*\d+[.)])\s+(.*)$/, (m, width) => wrapUnder(parseInline(m[2] as string), width, span(`${m[1]} `))],
  [/^\s*>\s?(.*)$/, (m, width) => wrapUnder(parseInline(m[1] as string, "dim").map((part) => ({ ...part, verbatim: true })), width, span(`${MARK.bar} `, "border"))],
];

function proseLines(source: string, width: number): Line[] {
  for (const [pattern, build] of PROSE_RULES) {
    const match = pattern.exec(source);
    if (match) return build(match, width);
  }
  return wrapSpans(parseInline(source), width).map((spans) => ({ spans }));
}

function textLines(lines: string[], widths: MarkdownWidths): Line[] {
  return splitTableSegments(lines).flatMap((segment) =>
    segment.kind === "table"
      ? tableLines(segment.table, widths.full)
      : segment.lines.flatMap((source) => proseLines(source, widths.prose)),
  );
}

function isBlank(row: Line): boolean {
  return row.lang === undefined && row.spans.every((s) => s.text.trim() === "");
}

/** No blank row first or last, and never two in a row. */
function tidy(rows: Line[]): Line[] {
  const out: Line[] = [];
  for (const row of rows) {
    const blank = isBlank(row);
    const afterBlank = out.length === 0 || isBlank(out[out.length - 1] as Line);
    if (!(blank && afterBlank)) out.push(blank ? { spans: [] } : row);
  }
  while (out.length > 0 && isBlank(out[out.length - 1] as Line)) out.pop();
  return out;
}

/** Markdown text as lines of spans. */
export function markdownLines(text: string, widths: MarkdownWidths): Line[] {
  const rows = fenceSegments(text.split("\n")).flatMap((segment) =>
    segment.code ? codeLines(segment, widths.full) : textLines(segment.lines, widths),
  );
  return tidy(rows);
}
