/**
 * The HTTP shapes of the browser transport (plan UI-D5: SSE for ops, POST
 * for commands). Pure: no fetch, no EventSource. Task w1-01; aligned with
 * the hosted routes at the web join (2026-11-27).
 *
 * The binding table is `contracts/web/v1/routes.json`: where a hosted UMRS
 * route exists it wins, and `r4 web` serves the same paths. Relative to
 * `base` (trailing slashes dropped; every id `encodeURIComponent`-ed):
 *
 *   events          GET  /sessions/{sid}/events[?last_event_id={afterSeq}]
 *   turn.send       POST /sessions/{sid}/queue                     { action: "append", content }
 *   turn.stop       POST /sessions/{sid}/venue/stop                {}
 *   venue.start     POST /sessions/{sid}/venue/start               {}
 *   venue.pause     POST /sessions/{sid}/venue/pause               {}
 *   venue.resume    POST /sessions/{sid}/venue/resume              {}
 *   ask (approval)  POST /sessions/{sid}/approvals/{aid}/decision  { decision }
 *   ask (question)  POST /sessions/{sid}/questions/{qid}/answer    { answer }
 *   task.verb       POST /sessions/{sid}/tasks/{taskId}/{verb}     {}  (planned: no server serves it yet)
 *   session.archive POST /sessions/{sid}/archive                  {}
 *   session.create  POST /sessions                                 {[name][, project]}
 *
 * An Ask id names its route: `approval:<aid>`, `question:<qid>` (the
 * prefix is dropped from the path; an id without it is used whole). An
 * approval's decision is its `optionId`; a reject is `reject`. A question's
 * answer is `optionId`, `note`, or both joined by a newline; a reject is
 * `null` (dismiss). `session.resync` is no request: the SSE transport
 * reopens the stream without a resume id, and the server starts it with a
 * snapshot.
 *
 * No HTTP route (`commandRequest` gives undefined): `session.resync`, a
 * `turn.send` to a Task (`taskId`), a plan-gate Ask, and an approval answer
 * without an option.
 */

import type { Command, CommandResult, HttpRequest } from "../types";

/**
 * The SSE URL of a session's op stream.
 *
 * `afterSeq` a positive integer: `?last_event_id=<afterSeq>` is appended (a
 * bare seq means the server's current epoch). Absent, 0, negative or not an
 * integer: no query. Example: `eventsUrl("/gw/companion/", "s 1", 7)` →
 * `/gw/companion/sessions/s%201/events?last_event_id=7`.
 *
 * On a reconnect the browser itself sends `Last-Event-ID` (`<epoch>:<seq>`);
 * the server prefers it over the query.
 */
export function eventsUrl(base: string, sid: string, afterSeq?: number): string {
  const url = `${sessionUrl(base, sid)}/events`;
  if (afterSeq !== undefined && Number.isInteger(afterSeq) && afterSeq > 0) {
    return `${url}?last_event_id=${afterSeq}`;
  }
  return url;
}

function rootOf(base: string): string {
  return base.replace(/\/+$/, "");
}

function sessionUrl(base: string, sid: string): string {
  return `${rootOf(base)}/sessions/${encodeURIComponent(sid)}`;
}

function post(url: string, body: Record<string, unknown>): HttpRequest {
  return { method: "POST", url, body };
}

type AskCommand = Extract<Command, { kind: "ask.answer" | "ask.reject" }>;

/** `askId` without its `<kind>:` prefix, encoded for a path segment. */
function askSegment(askId: string, prefix: string): string {
  return encodeURIComponent(askId.startsWith(prefix) ? askId.slice(prefix.length) : askId);
}

function approvalRequest(base: string, command: AskCommand): HttpRequest | undefined {
  const url = `${sessionUrl(base, command.sid)}/approvals/${askSegment(command.askId, "approval:")}/decision`;
  if (command.kind === "ask.reject") return post(url, { decision: "reject" });
  return command.optionId === undefined ? undefined : post(url, { decision: command.optionId });
}

/** A question's answer: the option, the note, or both on two lines. */
function questionAnswer(command: Extract<Command, { kind: "ask.answer" }>): string | undefined {
  const parts = [command.optionId, command.note].filter((part): part is string => part !== undefined);
  return parts.length > 0 ? parts.join("\n") : undefined;
}

function questionRequest(base: string, command: AskCommand): HttpRequest | undefined {
  const url = `${sessionUrl(base, command.sid)}/questions/${askSegment(command.askId, "question:")}/answer`;
  if (command.kind === "ask.reject") return post(url, { answer: null });
  const answer = questionAnswer(command);
  return answer === undefined ? undefined : post(url, { answer });
}

function askRequest(base: string, command: AskCommand): HttpRequest | undefined {
  if (command.askKind === "approval") return approvalRequest(base, command);
  if (command.askKind === "question") return questionRequest(base, command);
  return undefined;
}

function createRequest(base: string, command: Extract<Command, { kind: "session.create" }>): HttpRequest {
  const body = withOptional({}, "name", command.title);
  return post(`${rootOf(base)}/sessions`, withOptional(body, "project", command.project));
}

function venueRequest(base: string, command: Command): HttpRequest | undefined {
  switch (command.kind) {
    case "turn.stop":
      return post(`${sessionUrl(base, command.sid)}/venue/stop`, {});
    case "venue.start":
      return post(`${sessionUrl(base, command.sid)}/venue/start`, {});
    case "venue.pause":
      return post(`${sessionUrl(base, command.sid)}/venue/pause`, {});
    case "venue.resume":
      return post(`${sessionUrl(base, command.sid)}/venue/resume`, {});
    default:
      return undefined;
  }
}

/** The POST of one command (route table above), or undefined when the
 * command has no HTTP route. */
export function commandRequest(base: string, command: Command): HttpRequest | undefined {
  switch (command.kind) {
    case "turn.send":
      if (command.taskId !== undefined) return undefined;
      return post(`${sessionUrl(base, command.sid)}/queue`, { action: "append", content: command.text });
    case "ask.answer":
    case "ask.reject":
      return askRequest(base, command);
    case "task.verb": {
      const task = `${sessionUrl(base, command.sid)}/tasks/${encodeURIComponent(command.taskId)}`;
      return post(`${task}/${encodeURIComponent(command.verb)}`, {});
    }
    case "session.resync":
      return undefined;
    case "session.archive":
      return post(`${sessionUrl(base, command.sid)}/archive`, {});
    case "session.create":
      return createRequest(base, command);
    default:
      return venueRequest(base, command);
  }
}

/** `body` plus `key: value`, only when `value` is not undefined. */
function withOptional(body: Record<string, unknown>, key: string, value: string | undefined): Record<string, unknown> {
  return value === undefined ? body : { ...body, [key]: value };
}

/**
 * The ops in the `data` of one SSE message event.
 *
 * - A string holding a JSON object (not an array): `[that object]`.
 * - A string holding a JSON array: its elements that are objects (not
 *   null, not arrays), in order.
 * - Anything else (not a string, invalid JSON, a JSON number, string,
 *   boolean or null): `[]`. Never throws.
 */
export function parseEventData(data: unknown): unknown[] {
  if (typeof data !== "string") return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return [];
  }
  if (Array.isArray(parsed)) return parsed.filter(isObject);
  return isObject(parsed) ? [parsed] : [];
}

/** True for a plain object (not null, not an array). */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The parsed JSON of `body`, or undefined when it is not valid JSON. */
function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

/** `record[key]` when it is a non-empty string, else undefined. */
function messageField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** The `message` of an `error` object (`r4 web`'s `{error: {code, message}}`). */
function nestedMessage(record: Record<string, unknown>): string | undefined {
  const error = record.error;
  return isObject(error) ? messageField(error, "message") : undefined;
}

/**
 * The CommandResult of an HTTP response with status `status`, `ok` as the
 * Response's `ok`, and body text `body`.
 *
 * `ok` true: `{ ok: true }` when `body` is "" (after trimming); else
 * `{ ok: true, data }` with `data` the parsed JSON, or `body` itself when it
 * is not valid JSON.
 *
 * `ok` false: `{ ok: false, status, error }`. `error` is the body's JSON
 * `error` field when it is a non-empty string, else `error.message` when
 * `error` is an object (`r4 web`), else its `detail` field when that is a
 * non-empty string (the hosted routes), else `HTTP <status>`.
 */
export function resultOf(ok: boolean, status: number, body: string): CommandResult {
  const parsed = parseJson(body);
  if (ok) {
    if (body.trim() === "") return { ok: true };
    return { ok: true, data: parsed === undefined ? body : parsed };
  }
  const record = isObject(parsed) ? parsed : {};
  const error =
    messageField(record, "error") ?? nestedMessage(record) ?? messageField(record, "detail") ?? `HTTP ${status}`;
  return { ok: false, status, error };
}
