/**
 * The bodies of the sub-agent viewers (2026-12-25, audit AGENT-1, AGENT-2):
 * its facts, and its raw events as rows that open. Pure. Every row wraps,
 * and every text off the wire is made safe here (`safe`, `prose`).
 */

import { type GlyphOptions, type Line, MARK, SEP, type Span, formatClockSeconds, formatElapsed, span, stateGlyph } from "../../../../r4-console-core/src/render/index";
import { cleanText } from "./clean";
import type { DagOptions } from "./render-dag";
import { blank, moment, hanging, labelled, parts, prose, safe, title } from "./render-team";
import { type AgentEvent, type AgentEventsView, type AgentView, agentRunning } from "./targets-agent";
import { teamState } from "./targets-team";
import type { ViewerItem, ViewerList } from "./types";
import { listCursor, rowOpen } from "./list-keys";
import { wrapColumns, wrapLine } from "./wrap";

export const NO_EVENTS = "no event is recorded for this sub-agent yet";
export const NOT_RECORDED = "not recorded";
/** An open event shows at most this much of its data (the classic cap). */
export const EVENT_DATA_CAP = 12_000;
const EVENT_INDENT = 4;

type BodyOptions = DagOptions & { list?: ViewerList };

function span1(agent: AgentView, now: number | undefined): string {
  const end = agent.endedAt ?? (agentRunning(agent.status) ? (now ?? null) : null);
  return agent.startedAt === null || end === null ? "" : formatElapsed(Math.max(0, end - agent.startedAt));
}

function headSpans(agent: AgentView, options: DagOptions): Span[] {
  const state = teamState(agent.status);
  const rest = parts(span1(agent, options.now), safe(agent.model));
  const status = agent.status === "" ? "status not recorded" : safe(agent.status);
  return [span(`${stateGlyph(state, options)} ${status}`, state), ...(rest === "" ? [] : [span(`${SEP}${rest}`)])];
}

function errorRows(label: string, text: string, width: number, options: GlyphOptions): Line[] {
  if (text.trim() === "") return [];
  return wrapLine([span(`${stateGlyph("failed", options)} ${label}: ${safe(text).replace(/\s+/gu, " ").trim()}`, "failed")], width);
}

function timesText(agent: AgentView, tz: number): string {
  const started = moment(agent.startedAt, tz);
  const ended = moment(agent.endedAt, tz);
  return parts(started === "" ? "" : `started ${started}`, ended === "" ? "" : `ended ${ended}`);
}

function toolsText(tools: readonly string[] | null): string {
  if (tools === null) return NOT_RECORDED;
  return tools.length === 0 ? "none" : tools.join(", ");
}

function section(name: string, text: string, width: number): Line[] {
  const rows = text.trim() === "" ? [{ spans: [span(`  ${NOT_RECORDED}`, "dim")] }] : prose(text, width);
  return [blank(), title(name), ...rows];
}

/** A sub-agent's facts: how it stands and what went wrong first, then who
 * it is, then its task, its tools and its system prompt. A field the record
 * leaves empty has no row; the three sections say `not recorded`. */
export function agentLines(agent: AgentView, width: number, options: DagOptions = {}): Line[] {
  const fact = (label: string, value: string): Line[] => labelled(label, value, width);
  return [
    ...wrapLine(headSpans(agent, options), width),
    ...errorRows("it ended with an error", agent.terminalError, width, options),
    ...errorRows("its events were not all recorded", agent.eventLogError, width, options),
    ...fact("when", timesText(agent, options.utcOffsetMin ?? 0)),
    ...fact("runs", agent.executionKind),
    // `runs on`, not `venue` (UX review 2026-12-30, rubric-25).
    ...fact("runs on", agent.venue),
    ...fact("follow-ups", String(agent.followUps)),
    ...fact("events", agent.events === null ? "" : String(agent.events)),
    ...fact("parent", agent.parent),
    ...fact("parent session", agent.parentSessionId),
    ...fact("agent", agent.agentId),
    ...fact("session", agent.sessionId),
    ...section("Task", agent.task, width),
    ...section("Tools it was given", toolsText(agent.tools), width),
    ...section("System prompt", agent.systemPrompt, width),
  ];
}

/** `12:04:01 pm tool_call · read_file · ok · 0.4s` and the message's first words. */
function eventHead(event: AgentEvent, tz: number): string {
  const when = event.at === null ? "" : `${formatClockSeconds(event.at, tz)} `;
  const took = event.durationMs === null ? "" : formatElapsed(event.durationMs);
  return `${when}${parts(safe(event.type), safe(event.tool), safe(event.toolStatus), took)}`;
}

function codeRows(text: string, width: number): Line[] {
  const lead = " ".repeat(EVENT_INDENT);
  return cleanText(text)
    .split("\n")
    .flatMap((row) => wrapColumns(row, Math.max(1, width - EVENT_INDENT)).map((piece) => ({ spans: [span(lead + piece, "code")] })));
}

/** An open event: its message whole, then its data. */
function openRows(event: AgentEvent, width: number): Line[] {
  const message = event.message.trim() === "" ? [] : prose(event.message, width, EVENT_INDENT);
  const cut = event.data.length > EVENT_DATA_CAP;
  const data = event.data === "" ? [] : codeRows(event.data.slice(0, EVENT_DATA_CAP), width);
  const note = cut ? [{ spans: [span(`    the first ${EVENT_DATA_CAP} of ${event.data.length} characters`, "dim")] }] : [];
  const rows = [...message, ...data, ...note];
  return rows.length > 0 ? rows : [{ spans: [span("    no message and no data", "dim")] }];
}

/** The lead of a row of a list viewer: the focus bar, or a blank. */
export function rowLead(focused: boolean): Span {
  return focused ? span(`${MARK.focus} `, "bold") : span("  ");
}

function eventRows(event: AgentEvent, open: boolean, focused: boolean, width: number, tz: number): Line[] {
  const text = open ? eventHead(event, tz) : parts(eventHead(event, tz), safe(event.message));
  const rows = hanging("", text, Math.max(1, width - 2), 2).map((row, index) => ({ spans: [rowLead(focused && index === 0), ...row.spans] }));
  return open ? [...rows, ...openRows(event, width)] : rows;
}

/** `events 101–200 of 250`; the cut and the recording error in words. */
function eventsHead(log: AgentEventsView, width: number, options: GlyphOptions): Line[] {
  const last = log.before + log.events.length;
  const total = log.total === null ? "" : ` of ${log.total}`;
  const more = log.next === null ? "" : `${SEP}more on the next page (. next page)`;
  const cap = log.cap > 0 ? wrapLine([span(`a long text is abridged to its first ${log.cap} characters`, "dim")], width) : [];
  return [
    ...wrapLine([span(`events ${log.before + 1}–${last}${total}`, "bold"), span(more, "dim")], width),
    ...cap,
    ...errorRows("its events were not all recorded", log.eventLogError, width, options),
    blank(),
  ];
}

export function agentLogBody(log: AgentEventsView, width: number, options: BodyOptions = {}): { lines: Line[]; items: ViewerItem[] } {
  if (log.events.length === 0) return { lines: [...errorRows("its events were not all recorded", log.eventLogError, width, options), { spans: [span(NO_EVENTS, "dim")] }], items: [] };
  const lines = eventsHead(log, width, options);
  const cursor = listCursor(options.list, log.events.length);
  const items = log.events.map((event, index): ViewerItem => {
    const key = String(event.id);
    const open = rowOpen(options.list, key);
    const at = lines.length;
    lines.push(...eventRows(event, open, index === cursor, width, options.utcOffsetMin ?? 0));
    return { key, at, end: lines.length, open };
  });
  return { lines, items };
}
