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
 * 2026-12-24 (next-shell parity wave; audit rows IC-29, IC-30, C-8, slash
 * A31): after step 4, when the event names them, one dim span each for the
 * agent (` · agent <id>`), the task (` · task <id>`) and the progress
 * (` · 40%`): the classic Activity tabs told the agents' events apart and
 * this page dropped the three fields. The filter below is typed on the
 * page's prompt row (`logFilterKey`; the footer said read-only and the
 * controller passed ""); beside words it takes `tool:` (any tool event),
 * `tool:<name>` and `failed`. `get_event_log` answers the newest `limit`
 * events, so older ones are reached by asking for more (`olderLimit`,
 * `olderRow`). A console notice is drawn in the colour of its severity.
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
import { isErrorToast } from "../state/nav";
import { PICKER_TEXT_MAX } from "./types";

export const FAILED_WORDS: ReadonlySet<string> = new Set(["error", "failed", "failure", "timeout"]);
export const LOG_EMPTY = "no events yet";
/** The clock of an event whose timestamp cannot be read. */
export const NO_CLOCK = "--:--:--";
/** A state row of the document is cut by `docRows`; it is built this wide. */
const STATE_ROW_WIDTH = 400;
/** How many events `/log` asks for at first, and more with each `home` at the top. */
export const LOG_LIMIT = 200;
/** The most events `/log` ever asks for. */
export const LOG_LIMIT_MAX = 2000;
/** What the prompt row says of the filter while it is empty. */
export const LOG_FILTER_HINT = "type to filter (words, tool:, failed)";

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
    agent: text(entry.agent_id),
    task: text(entry.task_id),
    progress: finiteOr(entry.progress_pct, null),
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

/** Who the event belongs to and how far it is: one dim span each, only
 * for what the event names. */
function ownerSpans(event: LogEvent): Span[] {
  const parts = [
    (event.agent ?? "") === "" ? "" : `agent ${event.agent}`,
    (event.task ?? "") === "" ? "" : `task ${event.task}`,
    event.progress == null ? "" : `${Math.round(event.progress)}%`,
  ];
  return parts.filter((part) => part !== "").map((part) => span(`${SEP}${part}`, "dim"));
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
  return [...spans, ...ownerSpans(event)];
}

/** The filter's words, lower-cased, empty ones dropped. */
function filterWords(filter: string): string[] {
  return filter.toLowerCase().split(/\s+/u).filter((word) => word !== "");
}

/** One word of the filter against an event: `failed` is a failure,
 * `tool:` a tool event, `tool:<name>` a tool whose name has `<name>`; any
 * other word occurs in the event's text. */
function wordMatches(event: LogEvent, word: string): boolean {
  if (word === "failed") return isFailure(event);
  if (word.startsWith("tool:")) return event.tool !== "" && event.tool.toLowerCase().includes(word.slice("tool:".length));
  const haystack = `${event.type} ${event.tool} ${event.toolStatus} ${event.message} ${event.agent ?? ""} ${event.task ?? ""}`.toLowerCase();
  return haystack.includes(word);
}

/** The log page with no backend: there is no session to have events;
 * the console's own notices follow it. */
export const LOG_OFFLINE = "offline: no session events. Notices are below";

/** The events the filter shows, in order. */
export function filterEvents(events: readonly LogEvent[], filter: string): LogEvent[] {
  const words = filterWords(filter);
  return events.filter((event) => words.every((word) => wordMatches(event, word)));
}

export function logLines(events: readonly LogEvent[], filter: string, tzOffsetMin = 0): DocLine[] {
  const shown = filterEvents(events, filter);
  if (shown.length > 0) return shown.map((event) => logLine(event, tzOffsetMin));
  const empty = filterWords(filter).length === 0 ? LOG_EMPTY : `no event matches "${filter.trim()}"`;
  return [stateRowSpans({ kind: "empty", text: empty }, { width: STATE_ROW_WIDTH })];
}

// ── the filter on the prompt row, and older events ────────────────────────

/** The text of a chord, or "" when the chord is not typed text. */
function typedText(chord: string): string {
  if (chord === "space") return " ";
  const points = [...chord];
  const code = points[0]?.codePointAt(0) ?? 0;
  return points.length !== 1 || code < 0x20 || code === 0x7f ? "" : chord;
}

function typedFilter(filter: string, typed: string): string | null {
  if ([...filter].length >= PICKER_TEXT_MAX) return null;
  return typed.trim() === "" && filter === "" ? null : filter + typed;
}

/** The filter after one key, or null when the key is not the filter's (the
 * page scrolls or closes with it): typed text is added, Backspace removes
 * the last code point, Ctrl+U and Esc empty a filter that has text. */
export function logFilterKey(filter: string, chord: string): string | null {
  const typed = typedText(chord);
  if (typed !== "") return typedFilter(filter, typed);
  if (filter === "") return null;
  if (chord === "backspace") return [...filter].slice(0, -1).join("");
  return chord === "ctrl+u" || chord === "escape" ? "" : null;
}

/** The next `limit` of `get_event_log` when the page has every event it
 * asked for (there may be older ones); null when it has them all or the
 * cap is reached. */
export function olderLimit(count: number, limit: number): number | null {
  if (count < limit || limit >= LOG_LIMIT_MAX) return null;
  return Math.min(LOG_LIMIT_MAX, limit + LOG_LIMIT);
}

/** The first row while older events may exist: how to get them. */
export function olderRow(count: number, limit: number): DocLine[] {
  if (olderLimit(count, limit) === null) return [];
  return [[span(`   the newest ${count} events${SEP}home at the top loads older ones`, "dim")]];
}

/** The heading of the console's own notices under the session's events. */
export const NOTICES_HEADING = "Console notices";
/** At most this many notices are listed (the newest). */
export const NOTICES_MAX = 50;

/** The console's own notices (toasts and warnings the shell raised; `at`
 * epoch ms) as a section after the events: a blank line, the heading, one
 * line each (2026-12-04, P10: the classic Notifs pane listed them). None:
 * no section. */
export function noticeLines(notices: readonly Notice[], tzOffsetMin = 0, filter = ""): DocLine[] {
  const words = filterWords(filter);
  const shown = notices.filter((one) => Number.isFinite(one.at) && text(one.text) !== "" && noticeMatches(one, words)).slice(-NOTICES_MAX);
  if (shown.length === 0) return [];
  const rows = shown.map((one): DocLine => [span(` ${formatClockSeconds(one.at, tzOffsetMin)}`, "dim"), pad(2), span(text(one.text), NOTICE_STYLES[noticeSeverity(one)])]);
  return [[], [span(` ${NOTICES_HEADING} (${shown.length})`, "bold")], ...rows];
}

/** A console notice: a toast the shell raised. `severity` is kept by the
 * notice history when the notice had one (IC-30); it is read defensively. */
export interface Notice {
  at: number;
  text: string;
  severity?: unknown;
}

export type NoticeSeverity = "error" | "warning" | "info";

const SEVERITY_WORDS: Readonly<Record<string, NoticeSeverity>> = { error: "error", failed: "error", critical: "error", warning: "warning", warn: "warning" };
const NOTICE_STYLES: Readonly<Record<NoticeSeverity, Span["style"]>> = { error: "failed", warning: "blocked", info: undefined };

/** The severity a notice names; one that names none is an error when its
 * text reports a failure (`nav.ts` `isErrorToast`), else plain. */
export function noticeSeverity(notice: Notice): NoticeSeverity {
  const word = typeof notice.severity === "string" ? notice.severity.toLowerCase() : "";
  if (Object.hasOwn(SEVERITY_WORDS, word)) return SEVERITY_WORDS[word] as NoticeSeverity;
  return isErrorToast(notice.text) ? "error" : "info";
}

/** A notice under the filter: `failed` shows the errors, a `tool:` word no
 * notice, any other word must occur in the text. */
function noticeMatches(notice: Notice, words: readonly string[]): boolean {
  const haystack = notice.text.toLowerCase();
  return words.every((word) => (word === "failed" ? noticeSeverity(notice) === "error" : !word.startsWith("tool:") && haystack.includes(word)));
}
