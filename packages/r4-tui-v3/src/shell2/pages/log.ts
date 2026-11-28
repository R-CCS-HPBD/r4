/**
 * `/log`: the session's event log as one document (task ux-s6a-08; plan
 * section 4: Notifs and Events become one `log` artifact). Pure; never
 * throws.
 *
 * `text(value)` below is `oneLine(value)` (../sessions/entry.ts) for a
 * string, else "". A plain object is an object that is not null and not an
 * array.
 *
 * ## `parseEventLog(reply)`: `get_event_log` → `{ events: [...] }`
 *
 * One `LogEvent` per plain-object entry of the array `reply.events`, in
 * the order given (the server sends the oldest first); anything else gives
 * []. For an entry `e` at index `i`:
 * - `id`: `e.id` when it is a finite number, else `i`.
 * - `at` `text(e.timestamp)`; `type` `text(e.event_type)`; `message`
 *   `text(e.message)`; `tool` `text(e.tool_name)`; `toolStatus`
 *   `text(e.tool_status)`.
 * - `durationMs`: `e.tool_duration_ms` when it is a finite number, else null.
 * An entry whose `type`, `message` and `tool` are all "" is skipped.
 *
 * ## `clockOf(at)`
 *
 * The `HH:MM:SS` right after the `T` of an ISO time (the first match of
 * `/T(\d\d:\d\d:\d\d)/`); `--:--:--` when there is none. The time is shown
 * as the server wrote it: no time-zone conversion.
 *
 * ## `isFailure(event)`
 *
 * True when the lower-cased `toolStatus` is one of `FAILED_WORDS`, or the
 * lower-cased `type` contains `error` or `fail`.
 *
 * ## `logLine(event)`: one DocLine
 *
 * In this order:
 * 1. one blank, then `clockOf(event.at)`, style `dim`, as ONE span
 *    (` 12:00:03`); then `pad(2)`;
 * 2. the type, style `failed` when `isFailure(event)`, else `bold`; left
 *    out with its pad when "", else followed by `pad(2)`;
 * 3. when `tool` is not "": the tool (no style); then, when `toolStatus`
 *    is not "", one span ` <toolStatus>` (style `failed` when
 *    `isFailure(event)`, else `dim`); then, when `durationMs` is not null,
 *    one span ` <seconds>s` with one decimal (`(ms / 1000).toFixed(1)`),
 *    style `dim`;
 * 4. when `message` is not "": the message (no style), preceded by the
 *    core's `SEP` (no style, its own span) when step 3 drew a tool.
 * A span is built with the core's `span` (no `style` key when unstyled).
 *
 * ## `logLines(events, filter)`
 *
 * The filter is split on white space into words; an event is shown when
 * every lower-cased word occurs in the lower-cased
 * `${type} ${tool} ${toolStatus} ${message}`. An empty filter shows every
 * event. The shown events as `logLine`s, in order. None shown: one line
 * with one span of style `dim`: ` no events yet` (filter "" or blanks), or
 * ` no event matches "<filter trimmed>"`.
 */

import type { DocLine, LogEvent } from "./types";
import { oneLine } from "../sessions/entry";
import { type Span, SEP, pad, span } from "../sessions/render-kit";

export const FAILED_WORDS: ReadonlySet<string> = new Set(["error", "failed", "failure", "timeout"]);
export const LOG_EMPTY = " no events yet";
/** How many events `/log` asks for. */
export const LOG_LIMIT = 200;

/** A plain object: not null, not an array. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Wire text as one line; anything that is not a string is "". */
function text(value: unknown): string {
  return typeof value === "string" ? oneLine(value) : "";
}

/** The value when it is a finite number, else `fallback`. */
function finiteOr<T>(value: unknown, fallback: T): number | T {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** One entry of `reply.events`, or null when it is not an event to show. */
function eventOf(entry: unknown, index: number): LogEvent | null {
  if (!isPlainObject(entry)) return null;
  const type = text(entry.event_type);
  const message = text(entry.message);
  const tool = text(entry.tool_name);
  if (type === "" && message === "" && tool === "") return null;
  return {
    id: finiteOr(entry.id, index),
    at: text(entry.timestamp),
    type,
    message,
    tool,
    toolStatus: text(entry.tool_status),
    durationMs: finiteOr(entry.tool_duration_ms, null),
  };
}

export function parseEventLog(reply: unknown): LogEvent[] {
  if (!isPlainObject(reply) || !Array.isArray(reply.events)) return [];
  const events: LogEvent[] = [];
  for (const [index, entry] of reply.events.entries()) {
    const event = eventOf(entry, index);
    if (event !== null) events.push(event);
  }
  return events;
}

export function clockOf(at: string): string {
  const match = /T(\d\d:\d\d:\d\d)/.exec(at);
  return match?.[1] ?? "--:--:--";
}

export function isFailure(event: LogEvent): boolean {
  const type = event.type.toLowerCase();
  return FAILED_WORDS.has(event.toolStatus.toLowerCase()) || type.includes("error") || type.includes("fail");
}

/** The tool column: name, status and seconds; [] when there is no tool. */
function toolSpans(event: LogEvent): Span[] {
  if (event.tool === "") return [];
  const spans: Span[] = [span(event.tool)];
  if (event.toolStatus !== "") spans.push(span(` ${event.toolStatus}`, isFailure(event) ? "failed" : "dim"));
  if (event.durationMs !== null) spans.push(span(` ${(event.durationMs / 1000).toFixed(1)}s`, "dim"));
  return spans;
}

export function logLine(event: LogEvent): DocLine {
  const spans: Span[] = [span(` ${clockOf(event.at)}`, "dim"), pad(2)];
  if (event.type !== "") spans.push(span(event.type, isFailure(event) ? "failed" : "bold"), pad(2));
  const tools = toolSpans(event);
  spans.push(...tools);
  if (event.message !== "") {
    if (tools.length > 0) spans.push(span(SEP));
    spans.push(span(event.message));
  }
  return spans;
}

/** Every word of the filter occurs in the event's searchable text. */
function matches(event: LogEvent, words: readonly string[]): boolean {
  const haystack = `${event.type} ${event.tool} ${event.toolStatus} ${event.message}`.toLowerCase();
  return words.every((word) => haystack.includes(word));
}

export function logLines(events: readonly LogEvent[], filter: string): DocLine[] {
  const words = filter.toLowerCase().split(/\s+/u).filter((word) => word !== "");
  const shown = events.filter((event) => matches(event, words));
  if (shown.length > 0) return shown.map(logLine);
  const empty = words.length === 0 ? LOG_EMPTY : ` no event matches "${filter.trim()}"`;
  return [[span(empty, "dim")]];
}
