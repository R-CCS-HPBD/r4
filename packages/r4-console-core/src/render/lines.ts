/**
 * `renderLines(view, width, ui)`: one session's screen as rows of styled
 * text (plan sections 2.2 and 3.2). Pure: the same view, width and UI state
 * give the same rows, so the TUI's plain mode, the golden files and the web
 * tests read one renderer.
 *
 * Rows, top to bottom: header, Thread, live line (while a turn runs), dock,
 * composer, footer. The Side region (Tasks, the artifact viewer) is laid out
 * by the client beside these rows.
 */

import type { SessionView } from "../view/state";
import { asciiRow } from "./ascii";
import { composerRows, headerRow, liveLine, pageFooterRow, welcomeLines } from "./chrome";
import { type RenderCtx, type ThreadUi, makeCtx } from "./context";
import { CARD_MIN_ROWS, dockAsk, dockRows, showsCard } from "./dock";
import { isIdleThread } from "./note";
import { type Row, rowText } from "./spans";
import { BLANK, placed, threadTurnRows } from "./turn";

/** The Thread of the session, or of the Task named by `ui.taskId`. A
 * session nobody has talked in shows the welcome; its notes stand under it
 * (2026-12-25: a team that started in the background took the welcome and
 * its Recent list away). */
export function threadRows(ctx: RenderCtx): Row[] {
  const turns = threadTurnRows(ctx);
  if (!isIdleThread(ctx)) return turns;
  const notes = turns.length === 0 ? [] : [BLANK, ...turns];
  return [...placed(welcomeLines(ctx, notes.length), ctx), ...notes];
}

/** The Thread in `room` rows: its tail when it is longer, blank rows after
 * it when it is shorter. A valid focused row remains inside the viewport. */
function fitThread(rows: Row[], room: number | undefined, focus: string | undefined): Row[] {
  if (room === undefined) return rows;
  const size = Math.max(0, room);
  const selected = focus === undefined ? -1 : rows.findIndex((row) => row.id === focus);
  if (selected >= 0 && rows.length > size) {
    const start = Math.min(selected, rows.length - size);
    return rows.slice(start, start + size);
  }
  if (rows.length >= size) return rows.slice(rows.length - size);
  const blanks = Array.from({ length: size - rows.length }, (): Row => ({ region: "thread", spans: [] }));
  return [...rows, ...blanks];
}

/** Rows the dock may take: the Thread keeps at least half the screen (12
 * rows at 80x24). On a screen too short for that the dock still gets the
 * rows of the smallest card, but never more than the fixed rows leave. */
function dockRoom(height: number | undefined, fixed: number): number {
  if (height === undefined) return Number.POSITIVE_INFINITY;
  const left = Math.max(0, height - fixed);
  return Math.min(left, Math.max(CARD_MIN_ROWS, left - Math.floor(height / 2)));
}

/** A screen shorter than its fixed rows keeps the rows nearest the composer. */
function fitScreen(rows: Row[], height: number | undefined): Row[] {
  return height === undefined || rows.length <= height ? rows : rows.slice(rows.length - Math.max(0, height));
}

export function renderLines(view: SessionView, width: number, ui: ThreadUi = {}): Row[] {
  const ctx = makeCtx(view, width, ui);
  const live = liveLine(ctx);
  const composer = composerRows(ctx);
  const fixed = 2 + live.length + composer.length;
  const dock = dockRows(ctx, dockRoom(ui.height, fixed));
  const ask = dockAsk(ctx);
  const card = ask && showsCard(ask, ctx) ? ask : undefined;
  const room = ui.height === undefined ? undefined : ui.height - fixed - dock.length;
  const rows = [headerRow(ctx), ...fitThread(threadRows(ctx), room, ctx.ui.focus), ...live, ...dock, ...composer, pageFooterRow(ctx, card)];
  const shown = fitScreen(rows, ui.height);
  return ui.ascii ? shown.map(asciiRow) : shown;
}

/** The screen as plain text, one line per row: what a golden file holds. */
export function renderText(view: SessionView, width: number, ui: ThreadUi = {}): string {
  return `${renderLines(view, width, ui).map(rowText).join("\n")}\n`;
}
