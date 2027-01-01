/**
 * The inventory of the bridge's JSONL wire: every line type either maps to
 * ops or is dropped on purpose, with the reason. `tests/project/
 * inventory.test.ts` holds this table against the bridge's own lists (the
 * companion's event enum, the control schema, the console's channel table)
 * and against every line of the recordings, so a new line type fails that
 * test instead of vanishing. The test runs in the "Console core" CI job,
 * which a change under `r4/` alone does not start (2026-11-26): a type
 * added there goes red on the next TUI-scoped change, not on its own PR,
 * until the change scope lists the bridge's files (README, "Tests").
 *
 * A key is `family:type`:
 *   event:<type>     legacy `{"event": {type, message, data}}`
 *   envelope:<type>  control schema `{"type", "payload"}`
 *   channel:<key>    a one-way top-level key (`{"team_event": {...}}`)
 *   reply:<method>   the answer to a request the console sent
 *   request:<method> a request the console sent
 *   answer:<key>     an out-of-band line the console sent
 */

import { type Rec, isRecord } from "../view/fields";
import type { WireEntry } from "./state";

/** What a line type becomes: the ops it can emit, or why it emits none. */
export type Disposition = { ops: string } | { dropped: string };

const TASKS_LANE = "a Task row: projected from the store's own rows by src/tasks (lane UX-T1, plan UI-D9)";
const NOT_SENT = "in the control schema; the JSONL bridge does not send it";

export const BRIDGE_LINES: Readonly<Record<string, Disposition>> = {
  // ── Legacy events (CompanionEventType, plus the bridge's `turn_opened`) ──
  "event:turn_opened": { ops: "turn.open, session.patch" },
  "event:thinking": { ops: "block.add / block.patch (context), block.add (notice)" },
  "event:tool_selection": { ops: "block.add / block.patch (context)" },
  "event:response_start": { ops: "none: it marks the round, so a later response_done is not printed twice" },
  "event:response_chunk": { ops: "block.add / block.patch (text)" },
  "event:response_done": { ops: "block.add (text, only when the round streamed none), block.close" },
  "event:reasoning_delta": { ops: "block.add / block.patch (thinking); seen in a sub-agent log only" },
  "event:reasoning_done": { ops: "block.close (thinking); seen in a sub-agent log only" },
  "event:tool_call": { ops: "block.add (tool) or block.patch (primary argument)" },
  "event:tool_result": { ops: "block.close ok / failed / stopped, artifact.add (a written file)" },
  "event:tool_blocked": { ops: "block.close blocked" },
  "event:tools_disabled": { ops: "block.add (notice)" },
  "event:context_compact": { ops: "block.add (notice)" },
  "event:agent_spawn": { ops: "task.upsert, block.add (task)" },
  "event:agent_result": { ops: "task.upsert, block.close (task)" },
  "event:error": { ops: "block.add (error); none for the executor's echo of a failed tool_result" },

  // ── Control envelopes (control_schema._EVENT_TYPES) ──
  "envelope:thinking_delta": { ops: "block.add / block.patch (thinking)" },
  "envelope:thinking_done": { ops: "block.close (thinking)" },
  "envelope:tool_call_start": { ops: "block.add (tool)" },
  "envelope:cost": { ops: "session.patch (ctxPct, model); the turn's usage at turn.close" },
  "envelope:approval_request": { ops: "none by itself: its arguments become the preview of the ask.open that follows" },
  "envelope:tool_call_end": { dropped: "built from the legacy tool_result / tool_blocked that follows it; it cannot tell blocked from failed" },
  "envelope:tool_selection": { dropped: "the same record as the legacy tool_selection, which goes out even when the envelope is rejected" },
  "envelope:approval_decision": { dropped: `${NOT_SENT}; the console's own approval_response resolves the Ask` },
  "envelope:mode_change": { dropped: `${NOT_SENT}; the mode comes from state replies` },
  "envelope:budget_state": { dropped: `${NOT_SENT}; the cost envelope carries the context numbers` },
  "envelope:session_state": { dropped: `${NOT_SENT}; state replies carry the session` },
  "envelope:turn_progress": { dropped: `${NOT_SENT}; the live line counts blocks` },

  // ── One-way channels (wire.ts BridgeChannel) ──
  "channel:approval_request": { ops: "ask.open, block.patch (tool waiting), session.patch" },
  "channel:ask_user_request": { ops: "block.add (ask), ask.open, session.patch" },
  "channel:turn_stopped": { ops: "ask.resolve (expired), turn.close stopped, session.patch; none for the repeat the bridge writes" },
  "channel:session_title": { ops: "session.patch (title)" },
  // 2026-12-24 (next-shell parity, audit TEAM-2): still no op of project().
  // The native emitter has no port of it and the recorded ops of fx-work
  // (contracts/view/v1/fixtures) are held equal across both, so a client
  // that wants the Thread notes of a team-up calls projectTeamEvent() beside
  // project(), as it calls projectBridgeExit(). The Tasks rows: src/tasks/live.ts.
  "channel:team_event": { dropped: TASKS_LANE },
  "channel:project_job_event": { dropped: `${TASKS_LANE}; its start and end are a Thread note the console adds itself (r4-tui-v3 shell2 state/wire-notices.ts, 2026-12-24)` },
  "channel:worktree_event": { dropped: "UI state of the worktree picker, not conversation" },
  "channel:search_server_event": { dropped: "connection health: a footer exception and /status, not a block" },
  "channel:job_notification": { dropped: "not conversation: the console adds a Thread note and a toast itself (r4-tui-v3 shell2 state/wire-notices.ts, 2026-12-24; it was the classic tab's status notice)" },
  "channel:session_inbox": { ops: "a Thread note (turn.open, block.add notice, turn.close; block.patch when it is already there), for this session's own inbox only" },

  // ── What the console sent ──
  "request:send_message": { ops: "none by itself: its text is the user line of the turn.open that follows" },
  "request:confirm_plan": { ops: "none by itself: starts a turn" },
  "request:dispatch_slash_command": { ops: "none by itself: its command is the user line if a turn follows" },
  "request:session.venue_answer": { ops: "ask.resolve (a remote question), session.patch" },
  "request:session.venue_decide": { ops: "ask.resolve (a remote approval), session.patch" },
  "request:*": { dropped: "remembered by id only, to name its reply" },
  "answer:approval_response": { ops: "ask.resolve, block.patch (tool running), session.patch" },
  "answer:ask_user_response": { ops: "ask.resolve, block.close (ask), session.patch" },
  "answer:cancel_turn": { dropped: "the bridge answers with turn_stopped, which closes the turn" },

  // ── Replies ──
  "reply:initialize": { ops: "session.snapshot" },
  "reply:load_session": { ops: "session.snapshot" },
  "reply:send_message": { ops: "artifact.add + block.add (citations), block.add (error), turn.close with usage (stopped when cancelled), session.patch" },
  "reply:confirm_plan": { ops: "as send_message" },
  "reply:dispatch_slash_command": { ops: "as send_message, when the command ran a turn; session.snapshot when it cleared the conversation" },
  "reply:slash_aside": { ops: "session.patch (mode, model), or session.snapshot when it cleared the conversation; never a turn: the reply of a slash command sent while a turn was in flight" },
  "reply:inspect_subagent": { ops: "task.upsert, turn.open / turn.close with taskId, the child's blocks" },
  "reply:session.truncate": { ops: "session.snapshot of the cut session (a rewind)" },
  "reply:session.venue_sync": { ops: "while a remote turn is watched: block.add / block.patch (text, notice), turn.close; session.patch" },
  "reply:session.venue_questions": { ops: "ask.open / ask.resolve (expired) of remote questions, session.patch" },
  "reply:session.venue_approvals": { ops: "ask.open / ask.resolve (expired) of remote approvals, session.patch" },
  "reply:*": { ops: "session.patch (title, model, mode) and ask.open / ask.resolve for explicit pending-plan facts when the result carries this session; else none: inventory and Task rows are read by pages and by src/tasks" },
};

export const TURN_METHODS: readonly string[] = ["send_message", "confirm_plan", "dispatch_slash_command"];

const CHANNELS = Object.keys(BRIDGE_LINES)
  .filter((key) => key.startsWith("channel:"))
  .map((key) => key.slice("channel:".length));
const ANSWERS = ["approval_response", "ask_user_response", "cancel_turn"];

export interface LineKind {
  family: "event" | "envelope" | "channel" | "reply" | "request" | "answer" | "unknown";
  type: string;
  /** The part of the line the handler reads. */
  body: Rec;
}

function outKind(line: Rec): LineKind {
  if (isRecord(line.event)) return { family: "event", type: String(line.event.type), body: line.event };
  const channel = CHANNELS.find((key) => Boolean(line[key]));
  if (channel) return { family: "channel", type: channel, body: isRecord(line[channel]) ? line[channel] : {} };
  if (typeof line.type === "string" && isRecord(line.payload)) return { family: "envelope", type: line.type, body: line.payload };
  if (Object.hasOwn(line, "id")) return { family: "reply", type: "", body: line };
  return { family: "unknown", type: Object.keys(line)[0] ?? "", body: line };
}

function inKind(line: Rec): LineKind {
  if (typeof line.method === "string") return { family: "request", type: line.method, body: line };
  const answer = ANSWERS.find((key) => Object.hasOwn(line, key));
  if (answer) return { family: "answer", type: answer, body: isRecord(line[answer]) ? line[answer] : {} };
  return { family: "unknown", type: Object.keys(line)[0] ?? "", body: line };
}

/** Which line this is. A reply's `type` is filled in by `project()`, which
 * knows the request it answers. */
export function lineKind(entry: WireEntry): LineKind {
  return entry.dir === "in" ? inKind(entry.line) : outKind(entry.line);
}

/** The table row of a line kind; `request:*` and `reply:*` cover the
 * methods the table does not name. Undefined: a type nobody listed. */
export function dispositionOf(family: string, type: string): Disposition | undefined {
  const key = `${family}:${type}`;
  if (Object.hasOwn(BRIDGE_LINES, key)) return BRIDGE_LINES[key];
  const wildcard = `${family}:*`;
  return Object.hasOwn(BRIDGE_LINES, wildcard) ? BRIDGE_LINES[wildcard] : undefined;
}
