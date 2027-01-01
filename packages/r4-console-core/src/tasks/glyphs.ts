/**
 * The glyphs of a task row (plan section 2.5, "Glyphs"; section 2.6 mockups).
 *
 * Shape plus word, never colour alone: every state has a glyph and the row
 * says the state in words where the glyph is shared (`◦ waiting`,
 * `◦ sleeping`). The ASCII set serves `NO_COLOR` and the plain setting.
 *
 * The state glyphs are the plan's one table. Lane UX-R1 puts that table in
 * `packages/r4-design/tokens.json`; when both lanes have merged, this file
 * should read the state glyphs from there and keep only the kind glyphs.
 * Every glyph here is in the repertoire `tests/view/display-width.test.ts`
 * holds equal between the TUI and a browser.
 */

import type { TaskState } from "../view/types";

/** What a row's state reads as: the state, `needs` with an open
 * Ask or at a gate, `partial` for work that ended with a part of it done. */
export type Tone = "running" | "needs" | "done" | "partial" | "failed" | "stopped" | "waiting";

export interface GlyphSet {
  tone: Readonly<Record<Tone, string>>;
  /** Frames of the running glyph; one frame with reduced motion. */
  spinner: readonly string[];
  kind: Readonly<Record<string, string>>;
  /** A kind this client does not know: a dim notice row. */
  unknownKind: string;
  focusBar: string;
  needsArrow: string;
  ellipsis: string;
}

export const GLYPHS: GlyphSet = {
  tone: { running: "⠋", needs: "?", done: "✓", partial: "⊘", failed: "✗", stopped: "■", waiting: "◦" },
  spinner: ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"],
  kind: { agent: "⤷", role: "⤷", teamup: "▶", workflow: "▶", loop: "↻", job: "▣", plan: "☑" },
  unknownKind: "·",
  focusBar: "▌",
  needsArrow: "←",
  ellipsis: "…",
};

export const ASCII_GLYPHS: GlyphSet = {
  tone: { running: "*", needs: "?", done: "+", partial: "!", failed: "x", stopped: "#", waiting: "o" },
  spinner: ["*"],
  kind: { agent: "-", role: "-", teamup: ">", workflow: ">", loop: "@", job: "=", plan: ":" },
  unknownKind: ".",
  focusBar: "|",
  needsArrow: "<-",
  ellipsis: "...",
};

/** The running glyph with reduced motion: static. */
export const STATIC_RUNNING = "●";

const STATE_TONE: Readonly<Record<TaskState, Tone>> = {
  running: "running",
  queued: "waiting",
  waiting: "waiting",
  sleeping: "waiting",
  done: "done",
  failed: "failed",
  stopped: "stopped",
};

export function toneOf(state: TaskState, needsYou: boolean): Tone {
  return needsYou ? "needs" : STATE_TONE[state];
}

export interface GlyphOptions {
  /** The ASCII set (`NO_COLOR`, or the plain setting). */
  ascii?: boolean;
  /** A static running glyph. */
  reducedMotion?: boolean;
  /** Which spinner frame to draw; a client advances it on its timer. */
  spinnerFrame?: number;
}

export function glyphSet(options: GlyphOptions): GlyphSet {
  return options.ascii ? ASCII_GLYPHS : GLYPHS;
}

function runningGlyph(set: GlyphSet, options: GlyphOptions): string {
  if (options.reducedMotion && !options.ascii) return STATIC_RUNNING;
  const frame = Math.abs(Math.trunc(options.spinnerFrame ?? 0)) % set.spinner.length;
  return set.spinner[frame] as string;
}

export function toneGlyph(tone: Tone, options: GlyphOptions): string {
  const set = glyphSet(options);
  return tone === "running" ? runningGlyph(set, options) : set.tone[tone];
}

/** The glyph of a Task kind; undefined for a step or an iteration (their
 * row leads with the state glyph) and for a kind this client does not know. */
export function kindGlyph(kind: string, options: GlyphOptions): string | undefined {
  const set = glyphSet(options);
  return Object.hasOwn(set.kind, kind) ? set.kind[kind] : undefined;
}
