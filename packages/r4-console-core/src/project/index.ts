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

import { type Rec } from "../view/fields";
import type { ViewOp } from "../view/types";
import { approvalEnvelope, approvalRequest, approvalResponse, askUserRequest, askUserResponse } from "./asks";
import { EVENT_HANDLERS } from "./events";
import { type LineKind, dispositionOf, lineKind } from "./lines";
import { confirmPlanRequest, costEnvelope, patchFromReply, sessionReply, turnDone, turnFailed, turnRequest } from "./session";
import { type Projection, type WireEntry, own, patchSession, rec, text, wireId } from "./state";
import { subagentLog } from "./subagent";
import { toolStart } from "./tools";
import { appendThinking, bridgeExit, closeTurn, endThinking } from "./turn";

export { classifyError, retryAfterOf } from "./errors";
export { type Disposition, BRIDGE_LINES, TURN_METHODS, dispositionOf, lineKind } from "./lines";
export { type Projection, type WireEntry, createProjection } from "./state";
export { primaryArgOf, resultSizeOf } from "./tools";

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
  if (line.ok === true && result.cleared === true) sessionReply(p, at, rec(result.state));
};

/** A reply that failed outside a turn is the caller's to show. */
function okOnly(run: Handler): Handler {
  return (p, at, line) => {
    if (line.ok === true) run(p, at, rec(line.result));
  };
}

const turnRequested: Handler = (p, _at, line) => turnRequest(p, rec(line.params));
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
  "reply:inspect_subagent": okOnly(subagentLog),
  "reply:*": okOnly(patchFromReply),
  "request:send_message": turnRequested,
  "request:confirm_plan": planRequested,
  "request:dispatch_slash_command": turnRequested,
};

/** The handler of a line kind, or undefined when the table drops it. */
function handlerOf(kind: LineKind): Handler | undefined {
  if (kind.family === "event") {
    const run = own(EVENT_HANDLERS, kind.type);
    return run && ((p, at, event) => run(p, p.main, at, rec(event.data), text(event.message)));
  }
  return own(HANDLERS, `${kind.family}:${kind.type}`) ?? own(HANDLERS, `${kind.family}:*`);
}

/** Every request is remembered by id, so its reply can be named. */
function remember(p: Projection, kind: LineKind): void {
  const id = wireId(kind.body.id);
  if (kind.family === "request" && id) p.pending[id] = { method: kind.type, params: rec(kind.body.params) };
}

/** A reply is named by the request it answers; the request is then done. */
function named(p: Projection, kind: LineKind): LineKind {
  remember(p, kind);
  if (kind.family !== "reply") return kind;
  const id = wireId(kind.body.id);
  const pending = own(p.pending, id);
  delete p.pending[id];
  return { ...kind, type: pending ? pending.method : "?" };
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
