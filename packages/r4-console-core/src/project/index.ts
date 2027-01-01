/**
 * @r4/console-core/project: today's bridge wire → view ops, in the client
 * process (plan section 3.4, phase 1; lane UX-C2). No server change: the
 * input is the JSONL the companion bridge already speaks.
 *
 *   const projection = createProjection();
 *   for (const entry of wire) state = applyOps(state, project(projection, entry));
 *
 * Feed it every line in wire order, both directions: what the bridge wrote
 * (`dir: "out"`) and what the console sent (`dir: "in"`: the user line is in
 * the request, an Ask's answer in the console's own response). When the
 * bridge process ends, call `projectBridgeExit`.
 *
 * Deleted when every venue emits ops natively (plan section 3.4).
 */

import { type Rec, isRecord } from "../view/fields";
import type { ViewOp } from "../view/types";
import { approvalEnvelope, approvalRequest, approvalResponse, askUserRequest, askUserResponse } from "./asks";
import { EVENT_HANDLERS } from "./events";
import { type LineKind, TURN_METHODS, dispositionOf, lineKind } from "./lines";
import { sessionInbox } from "./notes";
import { remoteLeft, venueAnswer, venueApprovals, venueDecide, venueQuestions, venueSync } from "./remote";
import {
  confirmPlanRequest,
  costEnvelope,
  patchFromReply,
  sessionReply,
  slashStatePatch,
  turnDone,
  turnFailed,
  turnRequest,
} from "./session";
import { type PendingRequest, type Projection, type WireEntry, own, patchSession, rec, text, wireId } from "./state";
import { subagentLog } from "./subagent";
import { teamEvent } from "./team";
import { toolStart } from "./tools";
import { appendThinking, bridgeExit, closeTurn, endThinking } from "./turn";

export { classifyError, retryAfterOf } from "./errors";
export { inboxNoteText } from "./notes";
export { REMOTE_APPROVAL, REMOTE_QUESTION, remoteTurnOpen } from "./remote";
export { type Disposition, BRIDGE_LINES, TURN_METHODS, dispositionOf, lineKind } from "./lines";
export { type Projection, type WireEntry, createProjection } from "./state";
export { CONCLUSION_MAX, PLAN_RING_MAX, TEAM_RING_MAX, TEAM_START_HINT, planRing, teamRing } from "./team";
export { ARGS_MAX, argsTextOf, primaryArgOf, resultSizeOf } from "./tools";

type Handler = (p: Projection, at: number, body: Rec) => void;

const thinkingDelta: Handler = (p, at, payload) => {
  appendThinking(p, p.main, at, text(payload.text));
  if (payload.partial === false) endThinking(p, p.main, at);
};

/** An envelope without a call id cannot be paired: the legacy line carries the call. */
const toolCallStart: Handler = (p, at, payload) => {
  const callId = text(payload.tool_call_id);
  if (callId) toolStart(p, p.main, at, callId, text(payload.name), text(payload.args_summary));
};

/** The bridge writes `turn_stopped` twice per user Stop (`cancel_turn`, then
 * the turn's poll loop): the repeat finds nothing to close and must not
 * forget that the reply still to come belongs to the stopped turn. */
const turnStopped: Handler = (p, at) => {
  if (p.main.turnId !== null || p.pendingUser !== null) p.stopped = true;
  p.pendingUser = null;
  closeTurn(p, p.main, at, "stopped");
};

const sessionTitle: Handler = (p, at, payload) => {
  if (payload.session_id === p.sid) patchSession(p, at, { title: text(payload.name) });
};

const turnReply: Handler = (p, at, line) => {
  if (line.ok === true) turnDone(p, at, rec(line.result));
  else turnFailed(p, at, rec(line.error));
};

/** A slash command may have run a turn. One that cleared the conversation
 * (`/clear`) answers the new, empty state: a fresh snapshot. */
const slashReply: Handler = (p, at, line) => {
  turnReply(p, at, line);
  const result = rec(line.result);
  if (line.ok !== true) return;
  if (result.cleared === true) sessionReply(p, at, rec(result.state));
  else slashStatePatch(p, at, result);
};

/** The reply of a slash command sent while a turn was in flight (review
 * F3/F4, 2026-12-04): it never closes that turn nor drops its user line. */
const slashAsideReply: Handler = (p, at, line) => {
  if (line.ok !== true) return;
  const result = rec(line.result);
  if (result.cleared === true) sessionReply(p, at, rec(result.state));
  else slashStatePatch(p, at, result);
};

/** `session.truncate` (a rewind) answers the cut session's state: a snapshot. */
const truncateReply: Handler = (p, at, result) => sessionReply(p, at, rec(result.state));

/** A reply that failed outside a turn is the caller's to show. */
function okOnly(run: Handler): Handler {
  return (p, at, line) => {
    if (line.ok === true) run(p, at, rec(line.result));
  };
}

/** A remote turn's sync also keeps the session's title, model and mode current. */
const venueSyncReply: Handler = (p, at, result) => {
  venueSync(p, at, result);
  patchFromReply(p, at, result);
};

const turnRequested: Handler = (p, _at, line) => turnRequest(p, rec(line.params));
/** A slash command's command is the user line of a turn it runs, unless it
 * went out while a turn was in flight (an aside). */
const slashRequested: Handler = (p, _at, line) => {
  if (own(p.pending, wireId(line.id))?.aside !== true) turnRequest(p, rec(line.params));
};
const planRequested: Handler = (p, at, line) => confirmPlanRequest(p, at, rec(line.params));

const HANDLERS: Readonly<Record<string, Handler>> = {
  "envelope:thinking_delta": thinkingDelta,
  "envelope:thinking_done": (p, at, payload) => endThinking(p, p.main, at, text(payload.summary_hint)),
  "envelope:tool_call_start": toolCallStart,
  "envelope:cost": costEnvelope,
  "envelope:approval_request": (p, _at, payload) => approvalEnvelope(p, payload),
  "channel:approval_request": approvalRequest,
  "channel:ask_user_request": askUserRequest,
  "channel:turn_stopped": turnStopped,
  "channel:session_title": sessionTitle,
  "answer:approval_response": approvalResponse,
  "answer:ask_user_response": askUserResponse,
  "reply:initialize": okOnly(sessionReply),
  "reply:load_session": okOnly(sessionReply),
  "reply:send_message": turnReply,
  "reply:confirm_plan": turnReply,
  "reply:dispatch_slash_command": slashReply,
  "reply:slash_aside": slashAsideReply,
  "reply:inspect_subagent": okOnly(subagentLog),
  "reply:session.truncate": okOnly(truncateReply),
  "reply:session.venue_sync": okOnly(venueSyncReply),
  "reply:session.venue_questions": okOnly(venueQuestions),
  "reply:session.venue_approvals": okOnly(venueApprovals),
  "reply:*": okOnly(patchFromReply),
  "request:send_message": turnRequested,
  "request:confirm_plan": planRequested,
  "request:dispatch_slash_command": slashRequested,
  "request:session.venue_answer": venueAnswer,
  "request:session.venue_decide": venueDecide,
  "channel:session_inbox": sessionInbox,
};

/** The handler of a line kind, or undefined when the table drops it. */
function handlerOf(kind: LineKind): Handler | undefined {
  if (kind.family === "event") {
    const run = own(EVENT_HANDLERS, kind.type);
    return run && ((p, at, event) => run(p, p.main, at, rec(event.data), text(event.message)));
  }
  return own(HANDLERS, `${kind.family}:${kind.type}`) ?? own(HANDLERS, `${kind.family}:*`);
}

const SLASH_METHOD = "dispatch_slash_command";
/** The reply type of a slash command that went out mid-turn. */
const SLASH_ASIDE = "slash_aside";

/** A turn is open, or a turn request has no turn yet. */
function turnInFlight(p: Projection): boolean {
  return p.main.turnId !== null || p.pendingUser !== null;
}

/** A message or a plan answer goes out: a slash command still waiting for
 * its reply is an aside now, so its reply cannot end the new turn. */
function demoteSlashes(p: Projection): void {
  for (const pending of Object.values(p.pending)) if (pending.method === SLASH_METHOD) pending.aside = true;
}

/** Every request is remembered by id, so its reply can be named. A slash
 * command sent while a turn is in flight is an aside (review F3/F4). */
function remember(p: Projection, kind: LineKind): void {
  const id = wireId(kind.body.id);
  if (kind.family !== "request" || !id) return;
  const slash = kind.type === SLASH_METHOD;
  if (!slash && TURN_METHODS.includes(kind.type)) demoteSlashes(p);
  const request: PendingRequest = { method: kind.type, params: rec(kind.body.params) };
  if (slash && turnInFlight(p)) request.aside = true;
  p.pending[id] = request;
}

function replyType(pending: PendingRequest | undefined): string {
  if (!pending) return "?";
  return pending.aside === true ? SLASH_ASIDE : pending.method;
}

/** A reply is named by the request it answers; the request is then done. */
function named(p: Projection, kind: LineKind): LineKind {
  remember(p, kind);
  if (kind.family !== "reply") return kind;
  const id = wireId(kind.body.id);
  const pending = own(p.pending, id);
  delete p.pending[id];
  return { ...kind, type: replyType(pending) };
}

/**
 * Project one bridge line to the ops it means, in order. Changes
 * `projection` in place. A line of a type the inventory does not list
 * emits nothing and is counted in `projection.unknown`.
 */
export function project(projection: Projection, entry: WireEntry): ViewOp[] {
  projection.out = [];
  const kind = named(projection, lineKind(entry));
  const listed = dispositionOf(kind.family, kind.type);
  if (!listed) {
    const key = `${kind.family}:${kind.type}`;
    projection.unknown[key] = (own(projection.unknown, key) ?? 0) + 1;
    return [];
  }
  if ("ops" in listed) handlerOf(kind)?.(projection, entry.at, kind.body);
  return projection.out;
}

/** The bridge process ended; `code` is its exit code when known. The one
 * source of a `bridge_exit` error. */
export function projectBridgeExit(projection: Projection, at: number, code: number | null = null): ViewOp[] {
  projection.out = [];
  bridgeExit(projection, at, code);
  return projection.out;
}

/**
 * One `{"team_event": {...}}` line as Thread notes (2026-12-24, audit
 * TEAM-2/3/4, PRUN-2): a team started or failed to start, how a run ended,
 * a plan run's results, gate and budget. Beside `project()`, not in it:
 * `project()` drops the channel (`lines.ts` says why), so a client calls
 * this for the same wire entry. No ops for any other line, and none before
 * the session is known.
 */
export function projectTeamEvent(projection: Projection, entry: WireEntry): ViewOp[] {
  projection.out = [];
  const body = entry.dir === "out" ? entry.line.team_event : undefined;
  if (isRecord(body)) teamEvent(projection, entry.at, body);
  return projection.out;
}

/** The user stopped watching a remote turn (Esc Esc): it goes on on the
 * server, this console closes its view of it. No ops when none is watched. */
export function projectRemoteLeft(projection: Projection, at: number): ViewOp[] {
  projection.out = [];
  remoteLeft(projection, at);
  return projection.out;
}

/** Whether a line type maps to ops (true), is dropped on purpose (false) or
 * is not in the inventory (undefined). */
export function isMapped(family: string, type: string): boolean | undefined {
  const listed = dispositionOf(family, type);
  return listed && "ops" in listed;
}

/** The keys that have a handler: the inventory test holds them equal to
 * the table's `ops` rows. */
export function handledKeys(): string[] {
  const events = Object.keys(EVENT_HANDLERS).map((type) => `event:${type}`);
  return [...events, ...Object.keys(HANDLERS)].sort();
}
