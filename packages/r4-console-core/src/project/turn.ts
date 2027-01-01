/**
 * Turns and their plain blocks: open and close, streamed text, thinking,
 * the context line, notices and error blocks. Every function takes the
 * Thread it writes to, so the session's stream and a sub-agent's event log
 * go through the same code.
 */

import { fileChipLabels } from "../lib/file-chip";
import type { BlockError, TurnStatus, TurnUsage } from "../view/types";
import { type Rec } from "../view/fields";
import { ANSWER_KEEP, beforeClose, markToken } from "./closing";
import { type Projection, type Thread, blockId, emit, newTurnFacts, syncRunState } from "./state";

/** The open turn's id; a turn is opened first when the wire named none
 * (a line that arrives before, or without, `turn_opened`). */
export function ensureTurn(p: Projection, thread: Thread, at: number): string {
  return thread.turnId ?? openTurn(p, thread, at, "", takeUser(p, thread));
}

/** The user line of the turn request that is waiting for its turn. */
export function takeUser(p: Projection, thread: Thread): string {
  if (thread !== p.main) return "";
  const user = p.pendingUser ?? "";
  p.pendingUser = null;
  return user;
}

function resetTurn(thread: Thread, turnId: string, at: number): void {
  thread.facts = newTurnFacts(at);
  thread.contextBody = "";
  thread.turnId = turnId;
  thread.nextBlock = 0;
  thread.textId = null;
  thread.thinkingId = null;
  thread.contextId = null;
  thread.contextParts = {};
  thread.contextSummary = "";
  thread.streamed = false;
  thread.spoke = false;
  thread.tools = [];
  thread.usage = null;
}

/** Open a turn; `id` "" makes one up from the thread's key. */
export function openTurn(p: Projection, thread: Thread, at: number, id: string, user: string): string {
  thread.turnNo += 1;
  const turnId = id || `${thread.key}${thread.turnNo}`;
  resetTurn(thread, turnId, at);
  const turn: Rec = { id: turnId, user };
  if (thread.taskId) turn.taskId = thread.taskId;
  // G37 (2026-12-24): the images and PDFs the message names, as chips.
  const chips = fileChipLabels(user);
  if (chips.length > 0) turn.attachments = chips;
  emit(p, at, "turn.open", { turn });
  if (thread === p.main) {
    p.failed = false;
    syncRunState(p, at);
  }
  return turnId;
}

/** An Ask cannot outlive the turn that asked: the bridge releases its
 * waiter when the turn ends (`cancel_turn`). Its block stops waiting. */
function expireAsks(p: Projection, at: number): void {
  for (const [askId, track] of Object.entries(p.asks)) {
    emit(p, at, "ask.resolve", { askId, state: "expired" });
    if (track.blockId) emit(p, at, "block.close", { blockId: track.blockId, state: "stopped" });
  }
  p.asks = {};
}

/** Close the thread's open turn; nothing when none is open. */
export function closeTurn(p: Projection, thread: Thread, at: number, status: TurnStatus, usage?: TurnUsage): void {
  if (thread.turnId === null) return;
  const main = thread === p.main;
  if (main) expireAsks(p, at);
  beforeClose(p, thread, at, status);
  const fields: Rec = { turnId: thread.turnId, status };
  if (usage) fields.usage = usage;
  emit(p, at, "turn.close", fields);
  thread.turnId = null;
  thread.textId = null;
  thread.thinkingId = null;
  thread.tools = [];
  if (!main) return;
  p.failed = status === "failed";
  syncRunState(p, at);
}

// ── Text and thinking ───────────────────────────────────────────────────────

/** Streamed text: a new text block, or more of the open one. `whole` is
 * the answer of a turn that streamed nothing, given with its reply: text,
 * and not a first token (the time to it would be the whole turn). */
export function appendText(p: Projection, thread: Thread, at: number, chunk: string, whole = false): void {
  if (chunk === "") return;
  const turnId = ensureTurn(p, thread, at);
  endThinking(p, thread, at);
  thread.spoke = true;
  if (!whole) markToken(thread, at);
  thread.facts.answer = `${thread.facts.answer}${chunk}`.slice(-ANSWER_KEEP);
  if (thread.textId !== null) {
    emit(p, at, "block.patch", { blockId: thread.textId, append: chunk });
    return;
  }
  thread.textId = blockId(thread);
  emit(p, at, "block.add", { block: { id: thread.textId, turnId, kind: "text", body: chunk } });
}

/** The text block is complete: the round went on to a tool or ended. */
export function endText(p: Projection, thread: Thread, at: number): void {
  if (thread.textId === null) return;
  emit(p, at, "block.close", { blockId: thread.textId, state: "ok" });
  thread.textId = null;
}

export function appendThinking(p: Projection, thread: Thread, at: number, chunk: string): void {
  if (chunk === "") return;
  const turnId = ensureTurn(p, thread, at);
  markToken(thread, at);
  if (thread.thinkingId !== null) {
    emit(p, at, "block.patch", { blockId: thread.thinkingId, append: chunk });
    return;
  }
  thread.thinkingId = blockId(thread);
  emit(p, at, "block.add", { block: { id: thread.thinkingId, turnId, kind: "thinking", body: chunk } });
}

export function endThinking(p: Projection, thread: Thread, at: number, summary = ""): void {
  if (thread.thinkingId === null) return;
  const fields: Rec = { blockId: thread.thinkingId, state: "ok" };
  if (summary) fields.patch = { summary };
  emit(p, at, "block.close", fields);
  thread.thinkingId = null;
}

// ── Context line, notices, errors ───────────────────────────────────────────

const CONTEXT_ORDER = ["passages", "skills", "tools"];

/** Set one part of the turn's context line (`3 passages · skills code ·
 * 31/125 tools`). One block per turn: added by the first part, patched when
 * a later record changes the line. */
export function setContext(p: Projection, thread: Thread, at: number, parts: Record<string, string>, body: string): void {
  const turnId = ensureTurn(p, thread, at);
  Object.assign(thread.contextParts, parts);
  const summary = CONTEXT_ORDER.map((key) => thread.contextParts[key]).filter(Boolean).join(" · ");
  if (summary === thread.contextSummary) return;
  thread.contextSummary = summary;
  if (body) thread.contextBody = body;
  const fields: Rec = body ? { summary, body } : { summary };
  if (thread.contextId !== null) {
    emit(p, at, "block.patch", { blockId: thread.contextId, patch: fields });
    return;
  }
  thread.contextId = blockId(thread);
  emit(p, at, "block.add", { block: { id: thread.contextId, turnId, kind: "context", state: "ok", ...fields } });
}

/** A conversation-relevant fact as one dim row. */
export function addNotice(p: Projection, thread: Thread, at: number, summary: string): void {
  if (summary === "") return;
  const turnId = ensureTurn(p, thread, at);
  emit(p, at, "block.add", { block: { id: blockId(thread), turnId, kind: "notice", state: "ok", summary } });
}

/** A typed error row; it is never folded. `hint` is the server's recovery line. */
export function addError(p: Projection, thread: Thread, at: number, error: BlockError, summary: string, hint = ""): void {
  const turnId = ensureTurn(p, thread, at);
  const block: Rec = { id: blockId(thread), turnId, kind: "error", state: "failed", summary, error };
  if (hint) block.body = hint;
  emit(p, at, "block.add", { block });
}

/**
 * The bridge process ended (the client saw it exit; the wire cannot say so).
 * The one place that produces `bridge_exit`. The open turn fails with the
 * error row; with no turn open only the session state changes.
 */
export function bridgeExit(p: Projection, at: number, code: number | null): void {
  const main = p.main;
  if (main.turnId !== null) {
    const how = code === null ? "" : ` (code ${code})`;
    addError(p, main, at, { kind: "bridge_exit" }, `R4 bridge exited${how}`);
    closeTurn(p, main, at, "failed");
    return;
  }
  p.failed = true;
  syncRunState(p, at);
}
