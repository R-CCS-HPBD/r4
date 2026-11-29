/**
 * The dock above the composer (plan sections 2.2 and 2.3): the open Ask as
 * a card, or as one row when it must not take the focus, and up to three
 * queued messages. Zero rows normally.
 */

import { displayWidth } from "../lib/markdown-wrap";
import { askById, openAsks } from "../view/selectors";
import { tableGet } from "../view/state";
import type { Ask } from "../view/types";
import { type RenderCtx, INDENT, lead } from "./context";
import { MARK } from "./glyphs";
import { wrapSpans, wrapUnder } from "./inline";
import { softWrap } from "./markdown";
import { safeData } from "./safe";
import { type Row, type Span, justify, pad, span, spansWidth, truncateSpans } from "./spans";

/** The card is at most 100 columns wide. */
export const CARD_MAX_WIDTH = 100;
/** At most this many queued messages show. */
export const QUEUED_MAX = 3;

export interface AskOptionRow {
  /** The digit that answers with this option. */
  key: string;
  id: string;
  label: string;
  selected: boolean;
}

/** The options of an Ask as the card lists them: `▸ 1 Yes, once`. */
export function askOptions(ask: Pick<Ask, "options">, selected = 0): AskOptionRow[] {
  const at = Math.min(Math.max(0, selected), Math.max(0, ask.options.length - 1));
  return ask.options.map((option, index) => ({
    key: String(index + 1),
    id: option.id,
    label: option.label,
    selected: index === at,
  }));
}

/** `from reviewer › ` for an Ask of another thread than the one on screen. */
function origin(ask: Ask, ctx: RenderCtx): string {
  if (ask.taskId === undefined || ask.taskId === ctx.ui.taskId) return "";
  const title = tableGet(ctx.view.tasks, ask.taskId)?.title ?? ask.taskId;
  return `from ${title} ${MARK.crumb} `;
}

// ── card ────────────────────────────────────────────────────────────────────

function bordered(spans: Span[], inner: number): Row {
  const fill = pad(inner - spansWidth(spans));
  return { region: "dock", spans: [span(` ${MARK.bar} `, "border"), ...spans, fill, span(` ${MARK.bar}`, "border")] };
}

function titleRow(title: string, cardWidth: number): Row {
  const text = truncateSpans([span(title, "bold")], cardWidth - 6);
  const rule = "─".repeat(Math.max(1, cardWidth - 4 - spansWidth(text)));
  return { region: "dock", spans: [span(" ┌ ", "border"), ...text, span(` ${rule}┐`, "border")] };
}

/** The preview is never cut sideways: a long line continues after `↪`. */
function previewLines(ask: Ask, inner: number): Span[][] {
  if (!ask.preview) return [];
  return ask.preview.split("\n").flatMap((source) =>
    softWrap(source, inner, inner - 2).map((chunk, index) =>
      index === 0 ? [span(chunk, "code")] : [span(`${MARK.softWrap} `, "dim"), span(chunk, "code")],
    ),
  );
}

/** Where a page of preview and reason starts, and how far it can move. */
export interface AskCardScroll {
  /** Wrapped evidence rows one PgUp or PgDn moves. */
  page: number;
  /** Largest useful offset; every remaining row fits at the bottom. */
  maxOffset: number;
}

interface EvidenceWindow extends AskCardScroll {
  rows: Span[][];
}

function scrollOffset(offset: number, maxOffset: number): number {
  const whole = Number.isFinite(offset) ? Math.floor(offset) : 0;
  return Math.min(maxOffset, Math.max(0, whole));
}

/** One status row counts everything hidden on both sides of the window. */
function scrollStatus(above: number, below: number): Span[] {
  const upper = `${above} ${above === 1 ? "line" : "lines"} above`;
  const text = below === 0
    ? `${MARK.more} ${upper} ↑`
    : above === 0
      ? `${MARK.more} ${below} more lines ↓`
      : `${MARK.more} ${upper} ↑ · ${below} more lines ↓`;
  return [span(text, "dim")];
}

/** Input and confirmation stages keep their first row for the text/caret. */
function clipped(lines: Span[][], room: number): Span[][] {
  if (lines.length <= room) return lines;
  if (room <= 0) return [];
  const kept = room - 1;
  return [...lines.slice(0, kept), [span(`${MARK.more} ${lines.length - kept} more lines`, "dim")]];
}

function inputBody(preview: Span[][], reason: Span[][], room: number): EvidenceWindow {
  const forPreview = Math.min(preview.length, Math.ceil(room / 2));
  const shownReason = clipped(reason, room - forPreview);
  const rows = [...clipped(preview, room - shownReason.length), ...shownReason];
  return { rows, page: Math.max(1, room), maxOffset: 0 };
}

const ABOVE = "↑ ";
const BELOW = " ↓";
const DISCLOSURE_ROOM = displayWidth(ABOVE) + displayWidth(BELOW);

/** With one row, evidence and its hidden-line directions share that row. */
function compactEvidence(line: Span[], above: number, below: number, inner: number): Span[] {
  const prefix = above > 0 ? ABOVE : "";
  const suffix = below > 0 ? BELOW : "";
  const room = Math.max(0, inner - displayWidth(prefix) - displayWidth(suffix));
  return [
    ...(prefix === "" ? [] : [span(prefix, "dim")]),
    ...truncateSpans(line, room),
    ...(suffix === "" ? [] : [span(suffix, "dim")]),
  ];
}

/** A bounded window of the full evidence, with the options outside it. */
function scrolled(lines: Span[][], room: number, offset: number, inner: number): EvidenceWindow {
  if (lines.length <= room) return { rows: lines, page: Math.max(1, room), maxOffset: 0 };
  if (room <= 0) return { rows: [], page: 1, maxOffset: 0 };
  const page = Math.max(1, room - 1);
  const maxOffset = Math.max(0, lines.length - page);
  const at = scrollOffset(offset, maxOffset);
  const shown = lines.slice(at, at + page);
  const below = lines.length - at - shown.length;
  if (room === 1) return { rows: [compactEvidence(shown[0] ?? [], at, below, inner)], page, maxOffset };
  return { rows: [...shown, scrollStatus(at, below)], page, maxOffset };
}

/** Option rows in `room` rows: a window that keeps row `at` (the selected
 * option) in view, and a last row that counts the hidden ones. */
function windowed(rows: Span[][], room: number, at: number): Span[][] {
  if (rows.length <= room) return rows;
  if (room <= 0) return [];
  const kept = Math.max(1, room - 1);
  const start = Math.min(Math.max(0, at - kept + 1), rows.length - kept);
  const shown = rows.slice(start, start + kept);
  return room === 1 ? shown : [...shown, [span(`${MARK.more} ${rows.length - kept} more`, "dim")]];
}

const NOTE_HINT = "tab adds a note";

function optionRows(option: AskOptionRow, inner: number): Span[][] {
  const style = option.selected ? "bold" : undefined;
  const mark = span(`${option.selected ? MARK.selected : " "} ${option.key} `, style);
  return wrapUnder([span(option.label, style)], inner, mark).map((row) => row.spans);
}

/** `▸ 1 Yes, once`; a long label wraps under itself, it is never cut. More
 * options than `room` rows scroll around the selected one. The note hint
 * goes when it would need a row the card does not have. */
function optionLines(ask: Ask, ctx: RenderCtx, inner: number, room: number): Span[][] {
  const groups = askOptions(ask, ctx.ui.askSelected).map((option) => ({ option, rows: optionRows(option, inner) }));
  const before = groups.findIndex((group) => group.option.selected);
  const at = groups.slice(0, Math.max(0, before)).reduce((sum, group) => sum + group.rows.length, 0);
  const rows = windowed(groups.flatMap((group) => group.rows), room, at);
  if (!ask.allowNote) return rows;
  const hinted = withNoteHint(rows, inner);
  return hinted.length <= room ? hinted : rows;
}

/** The hint at the right of the last option, or under it when it has no room. */
function withNoteHint(rows: Span[][], inner: number): Span[][] {
  const hint = [span(NOTE_HINT, "dim")];
  const last = rows[rows.length - 1];
  const fits = last !== undefined && spansWidth(last) + 2 + NOTE_HINT.length <= inner;
  if (!fits) return [...rows, justify([], hint, inner)];
  return [...rows.slice(0, -1), justify(last, hint, inner)];
}

/** Rows of a card beside its body: the title and the bottom border. */
const CARD_FRAME = 2;
/** The smallest card: the frame and one row of body. */
export const CARD_MIN_ROWS = CARD_FRAME + 1;

/** The body of the card in `room` rows: preview and reason share one bounded
 * scrolling window, while the numbered options stay below it. */
function cardBody(ask: Ask, ctx: RenderCtx, inner: number, room: number, offset: number): EvidenceWindow {
  const preview = previewLines(ask, inner);
  const reason = ask.reason ? wrapSpans([span(ask.reason, "dim")], inner) : [];
  if (ask.options.length === 0) return inputBody(preview, reason, room);
  const held = Math.min(1, preview.length) + Math.min(1, reason.length);
  const options = optionLines(ask, ctx, inner, Math.max(1, room - held));
  const evidenceRoom = Math.max(0, room - options.length);
  const pagedInner = evidenceRoom === 1 ? Math.max(1, inner - DISCLOSURE_ROOM) : inner;
  const pagedPreview = evidenceRoom === 1 ? previewLines(ask, pagedInner) : preview;
  const pagedReason = evidenceRoom === 1 && ask.reason ? wrapSpans([span(ask.reason, "dim")], pagedInner) : reason;
  const evidence = scrolled([...pagedPreview, ...pagedReason], evidenceRoom, offset, inner);
  return { ...evidence, rows: [...evidence.rows, ...options] };
}

function cardMeasurements(ask: Ask, ctx: RenderCtx, maxRows: number, offset: number): EvidenceWindow {
  const cardWidth = Math.max(24, Math.min(ctx.width - 2, CARD_MAX_WIDTH));
  return cardBody(ask, ctx, cardWidth - 4, Math.max(1, maxRows - CARD_FRAME), offset);
}

/** The exact paging range of an Ask card, including text wrapping. */
export function askCardScroll(source: Ask, ctx: RenderCtx, maxRows = Number.POSITIVE_INFINITY): AskCardScroll {
  const { page, maxOffset } = cardMeasurements(safeData(source), ctx, maxRows, 0);
  return { page, maxOffset };
}

/** The Ask as a card: prompt, preview, reason, numbered options, in at most
 * `maxRows` rows (never fewer than `CARD_MIN_ROWS`). `offset` starts the
 * preview/reason window at that wrapped row; the options never scroll away. */
export function askCard(source: Ask, ctx: RenderCtx, maxRows = Number.POSITIVE_INFINITY, offset = 0): Row[] {
  const ask = safeData(source);
  const cardWidth = Math.max(24, Math.min(ctx.width - 2, CARD_MAX_WIDTH));
  const inner = cardWidth - 4;
  const body = cardMeasurements(ask, ctx, maxRows, offset);
  return [
    titleRow(`${origin(ask, ctx)}${ask.prompt}`, cardWidth),
    ...body.rows.map((spans) => bordered(spans, inner)),
    { region: "dock", spans: [span(` └${"─".repeat(cardWidth - 2)}┘`, "border")] },
  ];
}

// ── one row ─────────────────────────────────────────────────────────────────

const KIND_WORD: Record<string, string> = { approval: "approval", question: "question", plan: "plan" };

/** `? approval waiting — ^G to answer`: an Ask that takes no focus. */
function askRow(ask: Ask, ctx: RenderCtx, more: number): Row {
  const from = origin(ask, ctx);
  const what = from ? `${from}${ask.prompt}` : `${KIND_WORD[ask.kind] ?? "ask"} waiting`;
  const hint = more > 0 ? ` — ^G to answer (+${more} more)` : " — ^G to answer";
  const room = ctx.width - 3 - displayWidth(hint);
  const spans = [pad(1), lead(ctx, "needsYou"), ...truncateSpans([span(what)], room), span(hint, "dim")];
  return { region: "dock", spans };
}

/** The Ask the dock shows: the one being answered, else the oldest open one. */
export function dockAsk(ctx: RenderCtx): Ask | undefined {
  const chosen = ctx.ui.answering === undefined ? undefined : askById(ctx.view, ctx.ui.answering);
  return chosen?.state === "open" ? chosen : openAsks(ctx.view)[0];
}

/** Is the Ask drawn as a card? Yes when the user opened it; else only when
 * it belongs to the thread on screen and the user is not typing. */
export function showsCard(ask: Ask, ctx: RenderCtx): boolean {
  if (ctx.ui.answering === ask.id) return true;
  return ask.taskId === ctx.ui.taskId && (ctx.ui.input ?? "") === "";
}

/** Rows the Ask needs at least: a card's frame and one row, or its one row. */
function askMinRows(ctx: RenderCtx): number {
  const ask = dockAsk(ctx);
  if (!ask) return 0;
  return showsCard(ask, ctx) ? CARD_MIN_ROWS : 1;
}

/** The Ask in `maxRows` rows: the card when it has room for its frame, else
 * its one row, else nothing. */
function askRows(ctx: RenderCtx, maxRows: number): Row[] {
  const ask = dockAsk(ctx);
  if (!ask || maxRows < 1) return [];
  const more = openAsks(ctx.view).length - 1;
  const card = showsCard(ask, ctx) && maxRows >= CARD_MIN_ROWS;
  return card ? askCard(ask, ctx, maxRows) : [askRow(ask, ctx, more)];
}

// ── queued ──────────────────────────────────────────────────────────────────

function queuedRow(text: string, hint: string, ctx: RenderCtx): Row {
  const first = text.split("\n")[0] as string;
  const left = [span(`   ${MARK.user} ${first}`, "dim")];
  return { region: "dock", spans: justify(left, [span(`(${hint})`, "dim")], INDENT + ctx.avail) };
}

/** Queued messages, dim, the newest last: Up takes that one back. At most
 * `max` rows; the first row counts the messages that are not shown. */
export function queuedRows(ctx: RenderCtx, max = QUEUED_MAX): Row[] {
  const queued = ctx.ui.queued ?? [];
  const room = Math.max(0, Math.min(QUEUED_MAX, max));
  const hidden = Math.max(0, queued.length - room);
  const shown = queued.slice(hidden);
  return shown.map((text, index) => {
    const last = index === shown.length - 1;
    const count = index === 0 && hidden > 0 ? `+${hidden} more queued` : "queued";
    return queuedRow(text, last ? `${count} · ↑ to edit` : count, ctx);
  });
}

/** The dock: the Ask (card or row), then the queued messages, in at most
 * `maxRows` rows so the Thread keeps its own. The Ask is served first: the
 * queued rows take what its smallest form leaves, the card what they leave. */
export function dockRows(ctx: RenderCtx, maxRows = Number.POSITIVE_INFINITY): Row[] {
  const room = Math.max(0, maxRows);
  const queued = queuedRows(ctx, room - Math.min(room, askMinRows(ctx)));
  return [...askRows(ctx, room - queued.length), ...queued];
}
