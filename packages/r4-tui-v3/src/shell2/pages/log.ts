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
 * ## `clockOf(at, tzOffsetMin)`
 *
 * `hh:mm:ss` of the timestamp (the core's `parseStamp`) on the clock
 * `tzOffsetMin` minutes east of UTC; `--:--:--` when it is no time.
 * *Changed 2026-12-04 (lane ux): it was the digits after the `T` of the
 * wire's string, and the server writes UTC, so a user in Tokyo read a
 * clock nine hours behind the wall.*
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
import { formatClockSeconds, parseStamp, stateRowSpans } from "../../../../r4-console-core/src/render/index";
import { type Span, SEP, pad, span } from "../sessions/render-kit";

export const FAILED_WORDS: ReadonlySet<string> = new Set(["error", "failed", "failure", "timeout"]);
export const LOG_EMPTY = "no events yet";
/** The clock of an event whose timestamp cannot be read. */
export const NO_CLOCK = "--:--:--";
/** A state row of the document is cut by `docRows`; it is built this wide. */
const STATE_ROW_WIDTH = 400;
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

/** `hh:mm:ss` of the event on the user's clock (`tzOffsetMin` minutes east
 * of UTC), never the digits of the wire's string: the server writes UTC.
 * A timestamp that is no time: `NO_CLOCK`. */
export function clockOf(at: string, tzOffsetMin = 0): string {
  const ms = parseStamp(at);
  return ms === undefined ? NO_CLOCK : formatClockSeconds(ms, tzOffsetMin);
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

export function logLine(event: LogEvent, tzOffsetMin = 0): DocLine {
  const spans: Span[] = [span(` ${clockOf(event.at, tzOffsetMin)}`, "dim"), pad(2)];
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

export function logLines(events: readonly LogEvent[], filter: string, tzOffsetMin = 0): DocLine[] {
  const words = filter.toLowerCase().split(/\s+/u).filter((word) => word !== "");
  const shown = events.filter((event) => matches(event, words));
  if (shown.length > 0) return shown.map((event) => logLine(event, tzOffsetMin));
  const empty = words.length === 0 ? LOG_EMPTY : `no event matches "${filter.trim()}"`;
  return [stateRowSpans({ kind: "empty", text: empty }, { width: STATE_ROW_WIDTH })];
}

/** The heading of the console's own notices under the session's events. */
export const NOTICES_HEADING = "Console notices";
/** At most this many notices are listed (the newest). */
export const NOTICES_MAX = 50;

/** The console's own notices (toasts and warnings the shell raised; `at`
 * epoch ms) as a section after the events: a blank line, the heading, one
 * line each (2026-12-04, P10: the classic Notifs pane listed them). None:
 * no section. */
export function noticeLines(notices: readonly { at: number; text: string }[], tzOffsetMin = 0): DocLine[] {
  const shown = notices.filter((one) => Number.isFinite(one.at) && text(one.text) !== "").slice(-NOTICES_MAX);
  if (shown.length === 0) return [];
  const rows = shown.map((one): DocLine => [span(` ${formatClockSeconds(one.at, tzOffsetMin)}`, "dim"), pad(2), span(text(one.text))]);
  return [[], [span(` ${NOTICES_HEADING} (${shown.length})`, "bold")], ...rows];
}
