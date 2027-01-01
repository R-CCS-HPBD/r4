/**
 * The glyph tables of the console (UI overhaul plan 2026-11-24, section 2.5).
 *
 * One state table for every client: shape plus word, never colour alone.
 * `STATE_GLYPHS`, `STATE_GLYPHS_ASCII` and `SPINNER_FRAMES` mirror the
 * `glyph` entry of packages/r4-design/tokens.json; the core cannot import
 * outside src/, so tests/render/glyphs.test.ts holds the two equal.
 */

export type StateKey = "running" | "needsYou" | "done" | "failed" | "blocked" | "stopped" | "waiting";

export type StateGlyphs = Record<StateKey | "runningStatic", string>;

export const STATE_GLYPHS: StateGlyphs = {
  running: "⠋",
  runningStatic: "●",
  needsYou: "?",
  done: "✓",
  failed: "✗",
  blocked: "⊘",
  stopped: "■",
  waiting: "◦",
};

/** The set for `NO_COLOR` or the setting: `* ? + x ! # o`. */
export const STATE_GLYPHS_ASCII: StateGlyphs = {
  running: "*",
  runningStatic: "*",
  needsYou: "?",
  done: "+",
  failed: "x",
  blocked: "!",
  stopped: "#",
  waiting: "o",
};

export const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;

/** Marks that name a kind of row, not a state. In the ASCII set a drawn row
 * has them replaced in one pass (`ascii.ts`, 2026-12-25). */
export const MARK = {
  user: "›",
  note: "·",
  thinking: "∴",
  child: "⤷",
  run: "▶",
  artifact: "▤",
  plan: "☑",
  turnEnd: "└",
  focus: "▌",
  interrupted: "┄",
  more: "…",
  needsYou: "←",
  softWrap: "↪",
  selected: "▸",
  bullet: "•",
  bar: "│",
  answer: "→",
  crumb: "›",
  newBelow: "↓",
} as const;

export const SEP = " · ";

export interface GlyphOptions {
  /** The ASCII state set. */
  ascii?: boolean;
  /** A static mark instead of the spinner. */
  reducedMotion?: boolean;
  /** Which spinner frame to draw; a golden freezes it at 0. */
  spinnerFrame?: number;
}

function runningGlyph(table: StateGlyphs, opts: GlyphOptions): string {
  if (opts.ascii || opts.reducedMotion) return table.runningStatic;
  const frame = Math.abs(Math.trunc(opts.spinnerFrame ?? 0)) % SPINNER_FRAMES.length;
  return SPINNER_FRAMES[frame] as string;
}

export function stateGlyph(key: StateKey, opts: GlyphOptions = {}): string {
  const table = opts.ascii ? STATE_GLYPHS_ASCII : STATE_GLYPHS;
  return key === "running" ? runningGlyph(table, opts) : table[key];
}

const BLOCK_STATE_KEY: Record<string, StateKey> = {
  running: "running",
  ok: "done",
  failed: "failed",
  blocked: "blocked",
  waiting: "needsYou",
  stopped: "stopped",
};

const TASK_STATE_KEY: Record<string, StateKey> = {
  queued: "waiting",
  running: "running",
  waiting: "needsYou",
  sleeping: "waiting",
  done: "done",
  failed: "failed",
  stopped: "stopped",
};

const TURN_STATUS_KEY: Record<string, StateKey> = {
  running: "running",
  done: "done",
  failed: "failed",
  stopped: "stopped",
};

function keyOf(table: Record<string, StateKey>, state: string): StateKey {
  return Object.hasOwn(table, state) ? (table[state] as StateKey) : "waiting";
}

export const blockStateKey = (state: string): StateKey => keyOf(BLOCK_STATE_KEY, state);
export const taskStateKey = (state: string): StateKey => keyOf(TASK_STATE_KEY, state);
export const turnStatusKey = (status: string): StateKey => keyOf(TURN_STATUS_KEY, status);
