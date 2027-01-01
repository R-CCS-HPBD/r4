/**
 * What `project()` adds as a turn closes (2026-12-24, next-shell parity):
 * the rows of the files it edited (G01), the state of its to-do list (G15),
 * the ghost-update warning (G14), the model that answered (G23) and the
 * timing of its usage (G06). Every fact travels in a field the view
 * contract already has.
 */

import { isCannedReply, textClaimsChange } from "../lib/ghost-gate";
import type { TurnRound, TurnStatus, TurnUsage } from "../view/types";
import { flushEdits } from "./edits";
import { type Projection, type Thread, type TurnFacts, blockId, emit } from "./state";
import { settleTodos } from "./todos";

/** The words of the ghost-update warning (the classic `ghost-gate.ts`
 * reason, shortened). The block is a `notice` in state `blocked`: the
 * renderer draws that as a warning row. */
export const GHOST_WARNING =
  "the answer reports a change, but no tool that changes anything ran in this turn: ask it to verify before you rely on it";

/** The answer text kept for the ghost gate: its tail is what claims. */
export const ANSWER_KEEP = 20_000;

function ghostNotice(p: Projection, thread: Thread, at: number, status: TurnStatus): void {
  const facts = thread.facts;
  if (status !== "done" || facts.changed || thread.turnId === null) return;
  if (isCannedReply(facts.answer) || !textClaimsChange(facts.answer)) return;
  const block = { id: blockId(thread, "warn"), turnId: thread.turnId, kind: "notice", state: "blocked", summary: GHOST_WARNING };
  emit(p, at, "block.add", { block });
}

/** `model: <name>`: the line `render/turn.ts` `turnModel` reads. */
export function modelLine(model: string): string {
  return `model: ${model}`;
}

/** The model that answered (the one its `cost` lines named): the last line
 * of the turn's context block. The renderer reads it there for the open
 * footer, and for the footer of a turn another model answered. A turn with
 * no context block, or no `cost` line, has no model line. */
function modelFacts(p: Projection, thread: Thread, at: number): void {
  const model = thread.facts.model;
  if (model === "" || thread.contextId === null) return;
  const body = [thread.contextBody, modelLine(model)].filter((part) => part !== "").join("\n");
  emit(p, at, "block.patch", { blockId: thread.contextId, patch: { body } });
}

/** Everything a closing turn still owes the view, before its `turn.close`.
 * The edit rows and the to-do state belong to every thread; the warning and
 * the model only to the session's own turns. */
export function beforeClose(p: Projection, thread: Thread, at: number, status: TurnStatus): void {
  flushEdits(p, thread, at);
  settleTodos(p, thread, at);
  if (thread !== p.main) return;
  ghostNotice(p, thread, at, status);
  modelFacts(p, thread, at);
}

// ── Timing ──────────────────────────────────────────────────────────────────

/** The turn saw a token (text or thinking) at `at`. */
export function markToken(thread: Thread, at: number): void {
  const facts = thread.facts;
  facts.firstTokenAt ??= at;
  const round = facts.rounds[facts.rounds.length - 1];
  if (round && round.firstAt === null) round.firstAt = at;
}

/** A model round began (`response_start`). */
export function startRound(thread: Thread, at: number): void {
  thread.facts.rounds.push({ startedAt: at, firstAt: null, tokensAtStart: thread.usage?.tokens ?? 0 });
}

function roundsOf(facts: TurnFacts, tokens: number): TurnRound[] {
  return facts.rounds.map((round, index) => {
    const end = facts.rounds[index + 1]?.tokensAtStart ?? tokens;
    const usage: TurnRound = { tokIn: Math.max(0, end - round.tokensAtStart), tokOut: 0 };
    if (round.firstAt !== null && round.firstAt > round.startedAt) usage.ttftMs = round.firstAt - round.startedAt;
    return usage;
  });
}

/** The timing a turn's usage carries: the time to its first token, and its
 * rounds (the tokens of a round are the session total's change over it,
 * all counted as `tokIn`: the wire has no split per round). */
export function timingOf(thread: Thread): Pick<TurnUsage, "ttftMs" | "rounds"> {
  const facts = thread.facts;
  const out: Pick<TurnUsage, "ttftMs" | "rounds"> = {};
  // A first token at the turn's own instant is a clock that did not move
  // (a replayed recording), not a measure.
  if (facts.firstTokenAt !== null && facts.firstTokenAt > facts.openedAt) out.ttftMs = facts.firstTokenAt - facts.openedAt;
  if (facts.rounds.length > 0) out.rounds = roundsOf(facts, thread.usage?.tokens ?? 0);
  return out;
}
