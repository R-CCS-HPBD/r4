/**
 * A document page (`/status`, `/log`): lines that scroll, Esc closes, F5
 * asks again. Pure.
 *
 * Every span is drawn through the core's `safeText` here, whatever built
 * it: the last guard between server text and the terminal.
 */

import { type Row, safeText, truncateSpans } from "../../../../r4-console-core/src/render/index";
import { KEY, escKey } from "../keys-vocab";
import { TOAST_MS } from "../state/nav";
import type { DocEffect, DocLine, DocState } from "./types";

export function initialDoc(): DocState {
  return { scroll: 0 };
}

/** The greatest scroll offset: the last line is the last row on screen. */
export function docMaxScroll(total: number, room: number): number {
  return Math.max(0, total - Math.max(1, room));
}

/** A scroll offset that stays at the end as lines come (`/log` opens at
 * its newest event; the drawing and the keys clamp it). */
export const DOC_END = Number.POSITIVE_INFINITY;

/** The keys of a document page: arrows, PgUp/PgDn, Home/End scroll; Esc
 * closes; F5 refreshes; any other key changes nothing (same state). A move
 * starts from the scroll clamped to the end (`DOC_END`, or lines that went
 * away on a refresh). */
export function applyDocKey(state: DocState, chord: string, total: number, room: number): { state: DocState; effect?: DocEffect } {
  if (chord === "escape") return { state, effect: { kind: "close" } };
  if (chord === "f5") return { state, effect: { kind: "refresh" } };
  const page = Math.max(1, room - 1);
  const max = docMaxScroll(total, room);
  const moves: Record<string, number> = { up: -1, down: 1, pageup: -page, pagedown: page, home: -Infinity, end: Infinity };
  const move = moves[chord];
  if (move === undefined) return { state };
  const scroll = Math.min(max, Math.max(0, Math.min(state.scroll, max) + move));
  return scroll === state.scroll ? { state } : { state: { scroll } };
}

/** What a letter typed on a read-only document gets: the keys that work. */
export const DOC_KEYS_HINT = "this page scrolls with ↑↓ PgUp PgDn · esc closes";

/** How long the hint is on screen (`state/nav.ts` `TOAST_MS`): a letter
 * typed after that gets it again. */
export const DOC_HINT_MS = TOAST_MS;

/** `chord` is a key that types one character (`j`, `G`, `?`, a blank): on
 * a document it moves nothing. */
export function typesOnDoc(chord: string): boolean {
  return chord === "space" || [...chord].length === 1;
}

function cleanLine(line: DocLine, width: number): Row {
  const spans = line.map((one) => ({ ...one, text: safeText(one.text) }));
  return { region: "thread", spans: truncateSpans(spans, width) };
}

/** `height` rows of the document from `state.scroll` (clamped), each cut
 * to `width`; padded with blank rows. */
export function docRows(lines: readonly DocLine[], state: DocState, width: number, height: number): Row[] {
  if (height <= 0) return [];
  const start = docTop(state, lines.length, height);
  const shown = lines.slice(start, start + height).map((line) => cleanLine(line, width));
  const blanks = Array.from({ length: height - shown.length }, (): Row => ({ region: "thread", spans: [] }));
  return [...shown, ...blanks];
}

/** The keys a document page names in the footer (`keys-vocab.ts`): `esc`
 * is `back` when a page is under this one and `clear` over a typed filter
 * (`/log`), and F5 is `retry` after a read that failed. A page with verbs
 * names `. actions` in F5's place (2026-12-24; F5 still asks again: a
 * footer has three keys, as on a picker row with actions). */
export function docFooterKeys(context: { depth?: number; failed?: boolean; filter?: string; actions?: boolean } = {}): string[] {
  const esc = escKey({ depth: context.depth, filter: context.filter });
  if (context.actions === true && !context.failed) return [KEY.scroll, KEY.actions, esc];
  return [KEY.scroll, context.failed ? KEY.retry : KEY.reload, esc];
}

/** The first line shown for `state` (the scroll clamped to the end). */
export function docTop(state: DocState, total: number, room: number): number {
  return Math.min(state.scroll, docMaxScroll(total, room));
}
