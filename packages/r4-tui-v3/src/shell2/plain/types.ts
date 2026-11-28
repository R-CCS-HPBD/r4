/**
 * The seam of plain mode (`r4 console --plain`, lane UX-S7; plan section
 * 2.7 "Plain mode"): the blocks printed linearly, no alternate screen, no
 * spinner, for screen readers and pipes, with the same pure renderer the
 * goldens use.
 *
 *   view → transcript.ts (plainTurns) ┐
 *   open Asks → ask.ts (askLines)      ┴→ printer.ts (printStep) → new lines → stdout
 *   stdin line → input.ts (parsePlainLine) → run.ts → the session runtime
 *
 * Every module but `run.ts` is pure.
 */

import type { DockEffect } from "../dock/types";

export type PlainTurnStatus = "running" | "done" | "failed" | "stopped";

/** One turn of the session's Thread as plain text. */
export interface PlainTurn {
  id: string;
  status: PlainTurnStatus;
  /** Every row of the turn as text, top to bottom, trailing blanks trimmed:
   * the user's message, the blocks, the turn footer. */
  lines: string[];
  /** How many of the first `lines` are the user's message. */
  userCount: number;
}

/** One open Ask, already written out as lines (`askLines`). */
export interface PlainAsk {
  id: string;
  lines: string[];
}

/** What the printer is shown each time the view changes. */
export interface PlainFrame {
  /** The session's turns, oldest first. */
  turns: readonly PlainTurn[];
  /** The open Asks, oldest first. */
  asks: readonly PlainAsk[];
}

/** What has been printed already. Plain data: ids, never rows. */
export interface PrinterState {
  /** Turns whose user lines are out. */
  users: readonly string[];
  /** Turns whose remaining lines (blocks and footer) are out. */
  turns: readonly string[];
  /** Asks whose card is out. */
  asks: readonly string[];
  /** True once any line was printed. */
  started: boolean;
  /** The turn whose user lines are the last lines out; "" when something
   * else was printed after them (an Ask, another turn, a note of the
   * console). Its blocks then follow them directly; any other turn's
   * blocks get an empty line first. */
  userTail: string;
}

export interface PrintStep {
  state: PrinterState;
  /** The lines to print now, in order (no newline characters). */
  lines: string[];
}

/** What one line typed on stdin asks for. */
export type PlainCommand =
  | { kind: "none" }
  | { kind: "send"; text: string }
  | { kind: "answer"; effect: DockEffect }
  | { kind: "stop" }
  | { kind: "quit" }
  | { kind: "refused"; why: string };

/** The fields of an Ask the input parser reads. */
export interface AskInputRef {
  id: string;
  options: readonly { id: string; label: string }[];
}

/** Glyph options of plain text. */
export interface PlainGlyphs {
  ascii?: boolean;
}
