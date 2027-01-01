/**
 * Earlier messages of a loaded session as closed turns (`load_session`,
 * `initialize`, a rewind). Moved out of `session.ts` and completed on
 * 2026-12-24 (next-shell parity row G16, audit `chat.md` section C item 2):
 *
 *  - a turn starts at its user message's `timestamp` and ends at the last
 *    message of it, so the footer shows what the turn took and the time-gap
 *    clock works; every turn used to start and end at the load, and the
 *    footer read `0.0s`;
 *  - a `system` message is kept as a notice of its turn; it was dropped
 *    (a message of any other role, a tool's, still is);
 *  - `replay window: showing the last N of M messages` is the first row
 *    when the bridge sent only a window of the journal;
 *  - the messages the session had queued when it was saved are its last
 *    rows (`queuedTurn`).
 *
 * The journal keeps no tool rows and no end state. What it does say
 * (2026-12-25): a stopped turn stores the bridge's stop marker as its reply,
 * so that turn is `stopped`; every other one is `done`, which means closed
 * here, not answered: the renderer draws no tick on a turn without a reply.
 */

import { type Rec, isRecord } from "../view/fields";
import { count, firstLine, own, rec, text } from "./state";

export interface HistoryTurn {
  id: string;
  user: string;
  status: string;
  startedAt: number;
  endedAt: number;
  blocks: Rec[];
}

/** The end of the reply a stopped turn stores (`STOPPED_MESSAGE` of
 * `r4/companion/cancellation.py`), alone or after the partial answer. */
export const STOPPED_MARKER = "(Generation stopped.)";

/** How the turn of a reply ended, as far as the journal says. */
function statusOf(role: string, body: string, before: string): string {
  if (role !== "assistant") return before;
  return body.trim().endsWith(STOPPED_MARKER) ? "stopped" : "done";
}

function historyTurn(id: string, user: string, at: number): HistoryTurn {
  return { id, user, status: "done", startedAt: at, endedAt: at, blocks: [] };
}

/** When a message was written: its ISO `timestamp`; the load time without
 * one that parses. */
function messageTime(message: Rec, at: number): number {
  const parsed = typeof message.timestamp === "string" ? Date.parse(message.timestamp) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : at;
}

function textBlock(turn: HistoryTurn, body: string, at: number): Rec {
  return { id: `${turn.id}:b${turn.blocks.length + 1}`, kind: "text", state: "ok", body, startedAt: at, endedAt: at };
}

/** A system row: its first line is the notice, the rest its detail. */
function noticeBlock(turn: HistoryTurn, body: string, at: number): Rec {
  const summary = firstLine(body.trim());
  const block: Rec = { id: `${turn.id}:b${turn.blocks.length + 1}`, kind: "notice", state: "ok", summary, startedAt: at, endedAt: at };
  const rest = body.trim().split("\n").slice(1).join("\n").trim();
  if (rest !== "") block.body = rest;
  return block;
}

/** The turn a message that is not the user's belongs to; one with no user
 * line when the history starts with it. */
function lastTurn(turns: HistoryTurn[], at: number): HistoryTurn {
  if (turns.length === 0) turns.push(historyTurn("history-1", "", at));
  return turns[turns.length - 1] as HistoryTurn;
}

const BLOCK_OF: Readonly<Record<string, (turn: HistoryTurn, body: string, at: number) => Rec>> = {
  assistant: textBlock,
  system: noticeBlock,
};

function addReply(turns: HistoryTurn[], message: Rec, body: string, when: number): void {
  const make = own(BLOCK_OF, text(message.role));
  if (!make || body.trim() === "") return;
  const turn = lastTurn(turns, when);
  turn.blocks.push(make(turn, body, when));
  turn.status = statusOf(text(message.role), body, turn.status);
  turn.endedAt = Math.max(turn.endedAt, when);
}

/** Earlier messages as closed turns: a user message starts one, any other
 * message is a block of it. */
export function historyTurns(messages: unknown, at: number): HistoryTurn[] {
  const turns: HistoryTurn[] = [];
  for (const message of Array.isArray(messages) ? messages.filter(isRecord) : []) {
    const body = text(message.content);
    const when = messageTime(message, at);
    if (message.role === "user") {
      const id = text(rec(message.metadata).turn_id) || `history-${turns.length + 1}`;
      turns.push(historyTurn(id, body, when));
    } else addReply(turns, message, body, when);
  }
  return turns;
}

/** `replay window: showing the last 200 of 1,240 messages` (the classic
 * shell's words), or "" when the reply holds the whole journal. */
export function replayWindowText(result: Rec): string {
  const total = count(result.total_messages);
  const window = count(result.message_window);
  return total > window && window > 0 ? `replay window: showing the last ${window} of ${total} messages` : "";
}

/** The replay-window note as the first turn of a snapshot; none when the
 * whole journal came. It carries the time of the oldest message shown. */
export function replayWindowTurn(result: Rec, turns: readonly HistoryTurn[], at: number): HistoryTurn[] {
  const summary = replayWindowText(result);
  if (summary === "") return [];
  const when = turns[0]?.startedAt ?? at;
  const turn = historyTurn("history-window", "", when);
  turn.blocks.push({ id: "history-window:n1", kind: "notice", state: "ok", summary, startedAt: when, endedAt: when });
  return [turn];
}

/** `session.chat_queue`: the messages that were queued when the session
 * was saved. */
export function savedQueue(session: Rec): string[] {
  const queue = Array.isArray(session.chat_queue) ? session.chat_queue : [];
  return queue.filter((item): item is string => typeof item === "string" && item.trim() !== "");
}

/** What a loaded session says of a message that was queued and never sent. */
export const QUEUED_NOT_SENT = "queued when the session was saved, not sent";

/** `queued …, not sent: <first line>`; a longer message is the detail. */
function queuedBlock(body: string, index: number, at: number): Rec {
  const text = body.trim();
  const block: Rec = { id: `history-queue:n${index + 1}`, kind: "notice", state: "ok", summary: `${QUEUED_NOT_SENT}: ${firstLine(text)}`, startedAt: at, endedAt: at };
  if (text.includes("\n")) block.body = text;
  return block;
}

/** The saved queue as the last rows of a snapshot: one notice per message,
 * its text under it. They are shown, not sent: a client's own queue sends
 * without a key press, and the server keeps its copy until a client pops
 * it, so a client that took them would send them again after every
 * snapshot. */
export function queuedTurn(session: Rec, at: number): HistoryTurn[] {
  const queue = savedQueue(session);
  if (queue.length === 0) return [];
  const turn = historyTurn("history-queue", "", at);
  turn.blocks = queue.map((body, index) => queuedBlock(body, index, at));
  return [turn];
}
