/**
 * What a render needs beside the folded view: the width, a frozen clock and
 * the client's own UI state. None of it is in the view contract, so
 * `renderLines` stays a pure function of (view, width, ui).
 */

import type { SessionView } from "../view/state";
import { tableList } from "../view/state";
import { type GlyphOptions, type StateKey, stateGlyph } from "./glyphs";
import { safeData } from "./safe";
import { type Line, type Span, indent } from "./spans";

/** A row of "Recent in <project>" on the idle screen. Sessions are not in a
 * SessionView, so the client passes them. */
export interface RecentSession {
  title: string;
  state: StateKey;
  /** What happened: `6.7s · 5 tools`, `failed: model timeout`. */
  detail: string;
  /** When it last moved (epoch ms); omitted while it still runs. */
  at?: number;
}

/** Client UI state. Every field is optional; the defaults draw a quiet,
 * folded thread with a frozen spinner. */
export interface ThreadUi extends GlyphOptions {
  /** The clock (epoch ms). Default: the latest time found in the view. */
  now?: number;
  /** Minutes east of UTC for `hh:mm`. Default 0. */
  tzOffsetMin?: number;
  /** Draw the thread of this Task instead of the session's. */
  taskId?: string;
  /** Rows of the screen. Without it the rows are returned unpadded. */
  height?: number;
  /** Ctrl+O: every fold and detail open. */
  detail?: boolean;
  /** Per block or fold id: 1 = open, 2 = open with the whole body. */
  expand?: Readonly<Record<string, number>>;
  /** The focused block or fold id: it gets the bar in the gutter. */
  focus?: string;
  /** The composer text. Non-empty means the user is typing. */
  input?: string;
  /** Messages queued behind the running turn, oldest first. */
  queued?: readonly string[];
  /** The Ask whose card is open (Ctrl+G), whatever the composer holds. */
  answering?: string;
  /** The highlighted option of the open card. Default 0. */
  askSelected?: number;
  /** The idle screen's recent sessions. */
  recent?: readonly RecentSession[];
  /** Tokens used so far by the running turn. */
  liveTokens?: number;
  /** Rows that arrived below a scrolled-up view. */
  newBelow?: number;
  /** Footer exceptions: `umrs down`, `signed out`, `✗ bridge down`. */
  exceptions?: readonly string[];
  /** The key line of the idle welcome, by the client that draws it: each
   * names only keys that work there. Default: the terminal's
   * (`TERMINAL_WELCOME_KEYS`). Empty: no line. */
  welcomeKeys?: readonly string[];
  /** The keys valid for the focus; default: derived from the view. */
  keys?: readonly string[];
  /** The help key the footer ends in. Default `? help`: true while the
   * composer has the keys. A client names another (`f1 help`) while a list
   * that takes typed text has them, where `?` is a character. */
  help?: string;
  /** A toast: replaces the left half of the footer. */
  toast?: string;
  /** The header summary; default: counted from this session. */
  attention?: { running: number; needsYou: number };
  /** The idle welcome draws the R4 logo, the tagline with this version and
   * a `/tour` hint when they fit (`brand.ts`). Unset: no brand rows. */
  brand?: { version: string };
  /** No backend (`R4_TUI_BACKEND=offline`, `--demo`): the idle welcome
   * says so, and that chat is off. */
  offline?: boolean;
  /** The account the console is signed in as: the header says
   * `account@project`. Absent or "": the project alone. */
  account?: string;
  /** The user's `/statusline` output: a footer segment after the model,
   * cut to what the footer leaves. */
  statusline?: string;
}

/** The gutter and the indent of thread content (plan section 2.5). */
export const INDENT = 3;
const MIN_CONTENT = 16;

export interface RenderCtx {
  view: SessionView;
  width: number;
  now: number;
  ui: ThreadUi;
  /** Columns for a thread row: what the width leaves. Until 2026-12-14
   * prose stopped at 100 columns (`PROSE_MAX`); QA on a wide terminal:
   * "need to use full width". Content nested under a row is narrower. */
  avail: number;
  /** Columns code and tables may use. */
  full: number;
}

function latest(times: (number | undefined)[]): number {
  return times.reduce<number>((max, t) => (t !== undefined && t > max ? t : max), 0);
}

/** The latest time in the view: the clock of a render that is given none. */
export function lastActivity(view: SessionView): number {
  const turns = tableList(view.turns);
  const blocks = turns.flatMap((turn) => turn.blocks);
  return latest([
    ...turns.flatMap((turn) => [turn.startedAt, turn.endedAt]),
    ...blocks.flatMap((block) => [block.startedAt, block.endedAt]),
    ...tableList(view.tasks).flatMap((task) => [task.startedAt, task.endedAt]),
    ...tableList(view.asks).map((ask) => ask.openedAt),
  ]);
}

/** The view and the UI state are made display-safe here, once (safe.ts):
 * builders read them from the context only. */
export function makeCtx(view: SessionView, width: number, ui: ThreadUi = {}): RenderCtx {
  const full = Math.max(MIN_CONTENT, width - INDENT - 1);
  const now = ui.now ?? lastActivity(view);
  return { view: safeData(view), width, ui: safeData(ui), now, avail: full, full };
}

/** The same render `by` columns narrower: content nested under a row. */
export function narrowed(ctx: RenderCtx, by: number): RenderCtx {
  return { ...ctx, avail: Math.max(MIN_CONTENT, ctx.avail - by), full: Math.max(MIN_CONTENT, ctx.full - by) };
}

/** 0 = folded, 1 = open, 2 = open with the whole body. */
export function expandLevel(ctx: RenderCtx, id: string): number {
  const own = ctx.ui.expand && Object.hasOwn(ctx.ui.expand, id) ? ctx.ui.expand[id] : undefined;
  return own ?? (ctx.ui.detail ? 1 : 0);
}

export function glyph(ctx: RenderCtx, key: StateKey): Span {
  return { text: stateGlyph(key, ctx.ui), style: key };
}

/** The state glyph and the blank after it: the start of a row. */
export function lead(ctx: RenderCtx, key: StateKey): Span {
  return { text: `${stateGlyph(key, ctx.ui)} `, style: key };
}

export function shift(lines: readonly Line[], count: number): Line[] {
  return lines.map((row) => ({ ...row, spans: indent(row.spans, count) }));
}
