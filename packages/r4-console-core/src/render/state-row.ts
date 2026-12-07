/**
 * The one state row of a pane: what a list, a page or a viewer says when it
 * has nothing else to draw, or when what it draws is not the whole truth.
 * Every client prints the same shape and the same word (never colour alone):
 *
 * | Kind | Row | Meaning |
 * |---|---|---|
 * | `empty` | `· no sessions yet` | the read worked; there is nothing |
 * | `loading` | `⠋ loading…` | the read is on its way |
 * | `error` | `✗ failed: bridge timeout · f5 retry` | the read failed; the key asks again |
 * | `stale` | `◦ stale: bridge timeout · f5 retry` | rows of an older read are shown; the last read failed |
 * | `degraded` | `⊘ degraded: skills did not answer · f5 retry` | part of the read failed; the rest is shown |
 *
 * `stateRowSpans` is the row in a body; `stateChip` is the short form for a
 * header (`⠋ loading`, `◦ stale`). Pure: the glyph follows `GlyphOptions`
 * (the ASCII set, the static running mark).
 */

import { displayWidth } from "../lib/markdown-wrap";
import { fitEnd } from "./fit";
import { type GlyphOptions, MARK, SEP, type StateKey, stateGlyph } from "./glyphs";
import { safeText } from "./safe";
import { type Line, type Span, type Style, pad, span, truncateSpans } from "./spans";

export type PaneStateKind = "empty" | "loading" | "error" | "stale" | "degraded";

export interface PaneState {
  kind: PaneStateKind;
  /** What is empty (`no sessions yet`), or why it failed (`bridge timeout`).
   * Untrusted: it is cleaned here. */
  text?: string;
  /** The key that asks again (`f5 retry`); drawn for every kind but `empty`
   * and `loading`. It is never cut before `text`. */
  retry?: string;
}

export interface StateRowOptions extends GlyphOptions {
  /** Columns of the row. */
  width: number;
  /** Blanks before the glyph. Default 1. */
  indent?: number;
}

interface Shape {
  /** The glyph of the state table; undefined: the note mark `·`. */
  glyph?: StateKey;
  word: string;
  style: Style;
  /** The row may name the retry key. */
  retry: boolean;
}

const SHAPES: Readonly<Record<PaneStateKind, Shape>> = {
  empty: { word: "", style: "dim", retry: false },
  loading: { glyph: "running", word: "loading", style: "dim", retry: false },
  error: { glyph: "failed", word: "failed", style: "failed", retry: true },
  stale: { glyph: "waiting", word: "stale", style: "waiting", retry: true },
  degraded: { glyph: "blocked", word: "degraded", style: "blocked", retry: true },
};

/** The word of an empty pane that names nothing. */
export const EMPTY_WORD = "nothing here yet";
/** The least room a reason is worth drawing in. */
const TEXT_MIN = 4;

function shapeOf(kind: PaneStateKind): Shape {
  return Object.hasOwn(SHAPES, kind) ? SHAPES[kind] : SHAPES.empty;
}

function glyphOf(shape: Shape, options: GlyphOptions): string {
  return shape.glyph === undefined ? MARK.note : stateGlyph(shape.glyph, options);
}

function oneLine(text: string | undefined): string {
  return safeText(text ?? "").replace(/\s+/gu, " ").trim();
}

/** The word of a kind: `loading`, `failed`, `stale`, `degraded`; "" for `empty`. */
export function stateWord(kind: PaneStateKind): string {
  return shapeOf(kind).word;
}

/** The short form for a header: `⠋ loading`, `✗ failed`, `◦ stale`,
 * `⊘ degraded`; [] for `empty` (an empty pane says so in its body). */
export function stateChip(kind: PaneStateKind, options: GlyphOptions = {}): Span[] {
  const shape = shapeOf(kind);
  if (shape.word === "") return [];
  return [span(`${glyphOf(shape, options)} `, shape.glyph), span(shape.word, shape.style)];
}

/** `word`, or `word: text`, or the text alone for `empty`; `loading` ends in `…`. */
function headText(state: PaneState, shape: Shape, text: string): string {
  if (state.kind === "empty") return text === "" ? EMPTY_WORD : text;
  if (state.kind === "loading") return `${text === "" ? shape.word : text}${MARK.more}`;
  return text === "" ? shape.word : `${shape.word}: ${text}`;
}

/**
 * The row's spans, at most `options.width` columns: the indent, the glyph
 * (its state style), the word and the reason, then ` · <retry>`.
 *
 * When the row is too wide the reason is cut first (`…`), then left out;
 * the retry key goes only when the word alone does not leave it room. A
 * width of 0 or less gives [].
 */
export function stateRowSpans(state: PaneState, options: StateRowOptions): Span[] {
  const shape = shapeOf(state.kind);
  const lead = Math.max(0, options.indent ?? 1);
  const glyph = `${glyphOf(shape, options)} `;
  const tail = retryTail(state, shape);
  const room = options.width - lead - displayWidth(glyph) - displayWidth(tail);
  const spans = [pad(lead), span(glyph, shape.glyph ?? "dim"), span(fitHead(state, shape, room), shape.style)];
  if (tail !== "") spans.push(span(tail, "dim"));
  return truncateSpans(spans, options.width);
}

/** ` · f5 retry` for a kind that may ask again and a state that names the key. */
function retryTail(state: PaneState, shape: Shape): string {
  const retry = shape.retry ? oneLine(state.retry) : "";
  return retry === "" ? "" : `${SEP}${retry}`;
}

/** The word and the reason in `room` columns: whole, else the reason cut,
 * else (no room worth a reason) the word alone. An empty pane has only its
 * text, so that is cut. */
function fitHead(state: PaneState, shape: Shape, room: number): string {
  const full = headText(state, shape, oneLine(state.text));
  if (displayWidth(full) <= room) return full;
  if (state.kind === "empty") return fitEnd(full, room);
  const bare = headText(state, shape, "");
  return room - displayWidth(bare) >= TEXT_MIN ? fitEnd(full, room) : bare;
}

/** `stateRowSpans` as a `Line`. */
export function stateLine(state: PaneState, options: StateRowOptions): Line {
  return { spans: stateRowSpans(state, options) };
}
