/**
 * What plain mode prints next (lane UX-S7). Pure: the state says what is
 * out already, the frame says what the session holds now. Output is
 * append-only: a line, once printed, is never printed again or changed, so
 * a screen reader and a pipe read the session as a log.
 *
 * TASK ux-s7-03 implements `initialPrinter` and `printStep`; the doc
 * comments are the spec.
 */

import { BRAND_TAGLINE } from "../../../../r4-console-core/src/render/index";
import { OFFLINE_NEXT } from "../state/status-words";
import type { PlainAsk, PlainFrame, PlainPartRef, PlainTurn, PrintStep, PrinterState } from "./types";

/** The one line plain mode starts with: the brand, never the logo art (a
 * screen reader would spell out its box characters). */
export function plainStartLine(version: string): string {
  return `R4 · ${BRAND_TAGLINE} v${version}`;
}

/** How plain mode is used, printed once at the start and by `/help` (UX
 * review 2026-12-30, rubric-18: the mode started with the brand line alone
 * and refused `/help`). Only what plain mode reads (`input.ts`). No
 * numbered example: which number takes a note depends on the card (a
 * standing grant takes none). Each line fits 78 columns with its indent. */
export const PLAIN_HELP: readonly string[] = [
  "type a message and press Enter to send it",
  "a number and Enter answers a question; /reject refuses it",
  "words typed after the number go with that answer as a note",
  "/stop stops the running turn (Ctrl+C too); /quit ends; /help: these lines",
  "the other /commands, pages and keys are in the full console: r4 console",
];

/** The same with no backend: nothing can be sent, so only what still works
 * is named, and the next step (review of 2026-12-31: `nothing can be sent`
 * stood directly above `type a message and press Enter to send it`). */
export const PLAIN_HELP_OFFLINE: readonly string[] = [
  `to chat, ${OFFLINE_NEXT}`,
  "/quit ends this console; /help prints these lines",
];

/** The one line under the brand that says where the console stands: the
 * model, the mode and the sign-in, or that it is offline. Parts not known
 * are left out. */
export function plainStatusLine(parts: { model: string; mode: string; signIn: string }): string {
  return [parts.model, parts.mode, parts.signIn].filter((part) => part !== "").join(" · ");
}

/** A turn whose user lines are on the terminal already (a typed line, which
 * the terminal echoed): the same turn without them. */
export function withoutUserLines(turn: PlainTurn): PlainTurn {
  return { ...turn, lines: turn.lines.slice(turn.userCount), userCount: 0 };
}

/** The state after the agent was started again: what is remembered of
 * turns that are no longer in the session is forgotten. A new session
 * numbers its turns from the start, and a turn with the id of one printed
 * before the restart was taken for printed: nothing of it came out
 * (2026-12-31, found on the running console after Ctrl+C in a reply). */
export function forgetGone(state: PrinterState, live: readonly string[]): PrinterState {
  const here = (id: string): boolean => live.includes(id);
  return {
    ...state,
    users: state.users.filter(here),
    turns: state.turns.filter(here),
    ...(state.printedParts ? { printedParts: state.printedParts.filter((part) => here(part.turn)) } : {}),
    userTail: here(state.userTail) ? state.userTail : "",
  };
}

/** Nothing printed: every list empty, `started: false`, `userTail: ""`. */
export function initialPrinter(): PrinterState {
  return { users: [], turns: [], asks: [], started: false, userTail: "" };
}

/** The mutable lists a step fills; the returned state is built from copies. */
interface Draft {
  users: string[];
  turns: string[];
  asks: string[];
  lines: string[];
  userTail: string;
  printedParts?: PlainPartRef[];
}

/** One block of lines; `blank` asks for an empty line before it when started,
 * even when the block itself is empty (a turn with no user lines still sits
 * apart from the turn before it). True when anything was printed so far. */
function emit(draft: Draft, started: boolean, lines: readonly string[], blank: boolean): boolean {
  if (blank && started) draft.lines.push("");
  draft.lines.push(...lines);
  return started || draft.lines.length > 0;
}

/** The user lines of a turn go out at once, even while the turn runs. */
function printUser(draft: Draft, started: boolean, turn: PlainTurn): boolean {
  if (draft.users.includes(turn.id)) return started;
  const next = emit(draft, started, turn.lines.slice(0, turn.userCount), true);
  draft.users.push(turn.id);
  draft.userTail = turn.id;
  return next;
}

/** Whole-turn-only callers retain the original end-of-Turn behaviour. */
function printWholeRest(draft: Draft, started: boolean, turn: PlainTurn): boolean {
  if (turn.status === "running") return started;
  const next = emit(draft, started, turn.lines.slice(turn.userCount), draft.userTail !== turn.id);
  draft.turns.push(turn.id);
  draft.userTail = "";
  return next;
}

function partPrinted(draft: Draft, turn: PlainTurn, id: string): boolean {
  return draft.printedParts?.some((part) => part.turn === turn.id && part.id === id) ?? false;
}

function markPart(draft: Draft, turn: PlainTurn, id: string): void {
  const printed = draft.printedParts ?? [];
  printed.push({ turn: turn.id, id });
  draft.printedParts = printed;
}

/** Settled blocks go out as soon as all earlier blocks have settled. A live
 * block is a barrier: printing later rows now would reorder the transcript. */
function printParts(draft: Draft, started: boolean, turn: PlainTurn): boolean {
  let next = started;
  for (const part of turn.parts ?? []) {
    if (partPrinted(draft, turn, part.id)) continue;
    if (turn.status === "running" && !part.settled) break;
    next = emit(draft, next, part.lines, draft.userTail !== turn.id);
    markPart(draft, turn, part.id);
    draft.userTail = turn.id;
  }
  if (turn.status !== "running") {
    draft.turns.push(turn.id);
    draft.userTail = "";
  }
  return next;
}

/** Blocks follow the turn's own lines directly; after anything else (an Ask
 * the turn opened, a note) an empty line comes first. Ids make elapsed-time,
 * context and presentation updates idempotent instead of repeated output. */
function printRest(draft: Draft, started: boolean, turn: PlainTurn): boolean {
  if (draft.turns.includes(turn.id)) return started;
  return turn.parts ? printParts(draft, started, turn) : printWholeRest(draft, started, turn);
}

function printTurn(draft: Draft, started: boolean, turn: PlainTurn): boolean {
  return printRest(draft, printUser(draft, started, turn), turn);
}

function printAsk(draft: Draft, started: boolean, ask: PlainAsk): boolean {
  if (draft.asks.includes(ask.id)) return started;
  const next = emit(draft, started, ask.lines, true);
  draft.asks.push(ask.id);
  draft.userTail = "";
  return next;
}

/**
 * The lines to print for `frame`, and the state after them. Never changes
 * `state` (returns a new one). Steps, in this order:
 *
 * 1. For each turn of `frame.turns`, in order:
 *    a. If its id is not in `state.users`: print an empty line `""` first
 *       when anything was printed before (`started`, or an earlier line of
 *       this step), then `lines.slice(0, userCount)`; add the id to
 *       `users`.
 *    b. With `parts`, print each settled, unprinted part whose predecessors
 *       have settled, and the footer when the Turn ends. Without `parts`,
 *       retain the legacy behaviour: print `lines.slice(userCount)` only when
 *       the Turn ends. Add an empty line first when the last output was not
 *       this turn (`userTail`). A live block defers itself and later parts.
 *       Add the Turn id to `turns` once its final parts are out.
 * 2. For each Ask of `frame.asks`, in order, whose id is not in
 *    `state.asks`: print an empty line `""` when anything was printed
 *    before, then its `lines`; add the id to `asks`.
 *
 * `started` is true in the new state when it was true or this step printed
 * a line. `userTail` is the id of the turn whose user lines went out last,
 * "" once anything went out after them. Ids are appended in the order they
 * were printed. A turn or Ask that is no longer in the frame stays in the
 * state.
 */
export function printStep(state: PrinterState, frame: PlainFrame): PrintStep {
  const draft: Draft = {
    users: [...state.users],
    turns: [...state.turns],
    asks: [...state.asks],
    lines: [],
    userTail: state.userTail,
    ...(state.printedParts ? { printedParts: [...state.printedParts] } : {}),
  };
  let started = state.started;
  for (const turn of frame.turns) started = printTurn(draft, started, turn);
  for (const ask of frame.asks) started = printAsk(draft, started, ask);
  return {
    state: {
      users: draft.users,
      turns: draft.turns,
      asks: draft.asks,
      ...(draft.printedParts ? { printedParts: draft.printedParts } : {}),
      started,
      userTail: draft.userTail,
    },
    lines: draft.lines,
  };
}
