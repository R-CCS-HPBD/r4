/**
 * What plain mode prints next (lane UX-S7). Pure: the state says what is
 * out already, the frame says what the session holds now. Output is
 * append-only: a line, once printed, is never printed again or changed, so
 * a screen reader and a pipe read the session as a log.
 *
 * TASK ux-s7-03 implements `initialPrinter` and `printStep`; the doc
 * comments are the spec.
 */

import type { PlainAsk, PlainFrame, PlainTurn, PrintStep, PrinterState } from "./types";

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

/** The blocks and footer wait for the turn's end: they still change while it
 * runs. They follow the turn's own user lines directly when those are the
 * last lines out; after anything else (an Ask the turn opened, a note) an
 * empty line comes first, so they do not read as part of the Ask. */
function printRest(draft: Draft, started: boolean, turn: PlainTurn): boolean {
  if (turn.status === "running" || draft.turns.includes(turn.id)) return started;
  const next = emit(draft, started, turn.lines.slice(turn.userCount), draft.userTail !== turn.id);
  draft.turns.push(turn.id);
  draft.userTail = "";
  return next;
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
 *    b. If its `status` is not `"running"` and its id is not in
 *       `state.turns`: print an empty line `""` first when anything was
 *       printed before and the last lines out are not this turn's user
 *       lines (`userTail`), then `lines.slice(userCount)`; add the id to
 *       `turns`. (A running turn's blocks still change, so they wait for
 *       the turn's end; its user lines go out at once.)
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
  };
  let started = state.started;
  for (const turn of frame.turns) started = printTurn(draft, started, turn);
  for (const ask of frame.asks) started = printAsk(draft, started, ask);
  return {
    state: { users: draft.users, turns: draft.turns, asks: draft.asks, started, userTail: draft.userTail },
    lines: draft.lines,
  };
}
