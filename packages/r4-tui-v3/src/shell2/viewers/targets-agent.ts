/**
 * A sub-agent's facts and its raw event log (2026-12-25, next-shell parity;
 * audit AGENT-1, AGENT-2). Both come from one bridge read,
 * `inspect_subagent { session_id, after_id, limit }`
 * (`r4/src/r4/companion/ui/subagent_bridge.py`): the child session's record
 * and one page of its log. Pure but for `readAgentTarget`, which asks
 * through the port it is given.
 *
 * The read goes beside the view (`SessionRuntime.agentPage`): the same reply
 * folded into the view moves the child Thread's "last event taken" on, and
 * a later page read here first would lose the rows before it there.
 *
 * Every text stays as the wire has it; `render-agent.ts` makes it safe.
 */

import type { Task } from "../../../../r4-console-core/src/view/index";
import type { ViewerLoad, ViewerTarget } from "./types";
import { OFFLINE_NEEDS } from "../state/status-words";

/** Events of one page: the classic inspector's page. */
export const EVENT_PAGE_LIMIT = 100;
export const AGENT_UNREADABLE = "the sub-agent's record is not readable";

export interface AgentView {
  name: string;
  /** The status word as the record has it. */
  status: string;
  model: string;
  executionKind: string;
  venue: string;
  followUps: number;
  /** The parent agent: its Task's title when it is one here, else its id. */
  parent: string;
  parentSessionId: string;
  agentId: string;
  sessionId: string;
  task: string;
  systemPrompt: string;
  /** null: the record does not say which tools it was given. */
  tools: readonly string[] | null;
  terminalError: string;
  eventLogError: string;
  /** Epoch milliseconds; null when the record has no time. */
  startedAt: number | null;
  endedAt: number | null;
  /** Events in its log; null when the reply does not count them. */
  events: number | null;
}

export interface AgentEvent {
  id: number;
  type: string;
  at: number | null;
  message: string;
  tool: string;
  toolStatus: string;
  durationMs: number | null;
  /** The event's data as indented JSON; "" without any. */
  data: string;
}

export interface AgentEventsView {
  events: readonly AgentEvent[];
  /** Events of the pages before this one. */
  before: number;
  total: number | null;
  /** The cursor of the next page; null on the last one. */
  next: number | null;
  /** Characters the bridge keeps of one text; 0 when it cuts none. */
  cap: number;
  /** The agent still runs, so its log still grows. */
  live: boolean;
  eventLogError: string;
}

/** Where a page of events starts; `trail` holds the pages before it. */
export interface EventPage {
  after: number;
  before: number;
}

export type AgentTarget = Extract<ViewerTarget, { kind: "agent" | "agentlog" }>;

export interface AgentReadPort {
  /** One page of the log of the sub-agent Task `taskId`, with its record. */
  agentPage?(taskId: string, afterId: number, limit: number): Promise<unknown>;
  /** The title of a Task of the session; "" when it is none. */
  taskTitle(taskId: string): string;
}

type Rec = Record<string, unknown>;

function rec(value: unknown): Rec {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Rec) : {};
}

function word(row: Rec, key: string): string {
  const value = row[key];
  return typeof value === "string" ? value : "";
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** An ISO time (or epoch seconds, a stored row's) as epoch milliseconds. */
function timeOf(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? Math.round(value * 1000) : null;
  const at = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isNaN(at) ? null : at;
}

function toolNames(value: unknown): string[] | null {
  return Array.isArray(value) ? value.filter((one): one is string => typeof one === "string") : null;
}

/** The facts of `reply`; undefined when it holds no record. */
export function agentView(reply: unknown, taskTitle: (id: string) => string = () => ""): AgentView | undefined {
  const row = rec(rec(reply).session);
  if (word(row, "agent_id") === "") return undefined;
  const parent = word(row, "parent_agent_id");
  return {
    name: word(row, "name"),
    status: word(row, "status"),
    model: word(row, "model"),
    executionKind: word(row, "execution_kind"),
    venue: word(row, "venue"),
    followUps: count(row.follow_up_count) ?? 0,
    parent: taskTitle(parent) || parent,
    parentSessionId: word(row, "parent_session_id"),
    agentId: word(row, "agent_id"),
    sessionId: word(row, "id"),
    task: word(row, "task"),
    systemPrompt: word(row, "system_prompt"),
    tools: toolNames(row.declared_tools),
    terminalError: word(row, "terminal_error"),
    eventLogError: word(row, "event_log_error"),
    startedAt: timeOf(row.started_at),
    endedAt: timeOf(row.ended_at),
    events: count(rec(reply).total_events),
  };
}

function dataText(value: unknown): string {
  if (typeof value === "string") return value;
  const empty = typeof value !== "object" || value === null || Object.keys(value).length === 0;
  return empty ? "" : JSON.stringify(value, null, 2);
}

function eventOf(value: unknown): AgentEvent {
  const row = rec(value);
  return {
    id: count(row.id) ?? 0,
    type: word(row, "event_type") || "event",
    at: timeOf(row.timestamp),
    message: word(row, "message"),
    tool: word(row, "tool_name"),
    toolStatus: word(row, "tool_status"),
    durationMs: count(row.tool_duration_ms),
    data: dataText(row.data),
  };
}

export function agentRunning(status: string): boolean {
  return status.toLowerCase() === "running";
}

/** The page of events in `reply`; undefined when it holds none. */
export function agentEventsView(reply: unknown, before: number): AgentEventsView | undefined {
  const page = rec(reply);
  if (!Array.isArray(page.events)) return undefined;
  const session = rec(page.session);
  const next = page.has_more === true ? count(page.next_after_id) : null;
  return {
    events: page.events.map(eventOf),
    before,
    total: count(page.total_events),
    next,
    cap: page.event_payloads_may_be_abridged === true ? (count(page.event_payload_cap) ?? 0) : 0,
    live: agentRunning(word(session, "status")),
    eventLogError: word(session, "event_log_error"),
  };
}

/** The viewer of the `details` or `events` verb of a sub-agent's Task. */
export function agentTarget(task: Task, verb: string): AgentTarget | undefined {
  if (task.kind !== "agent" || (verb !== "details" && verb !== "events")) return undefined;
  const base = { sid: task.sessionId, taskId: task.id, title: task.title === "" ? task.id : task.title, agentId: task.id };
  return verb === "details" ? { kind: "agent", ...base } : eventsTarget(base);
}

/** The first page of a sub-agent's events. */
export function eventsTarget(base: { sid: string; taskId?: string; title: string; agentId: string }): AgentTarget {
  return { kind: "agentlog", ...base, page: { after: 0, before: 0 }, trail: [] };
}

async function readFacts(port: AgentReadPort, read: NonNullable<AgentReadPort["agentPage"]>, target: Extract<AgentTarget, { kind: "agent" }>): Promise<ViewerLoad> {
  const agent = agentView(await read(target.agentId, 0, 1), port.taskTitle);
  return agent === undefined ? { phase: "error", message: AGENT_UNREADABLE } : { phase: "ready", content: { kind: "agent", agent } };
}

async function readEvents(read: NonNullable<AgentReadPort["agentPage"]>, target: Extract<AgentTarget, { kind: "agentlog" }>): Promise<ViewerLoad> {
  const log = agentEventsView(await read(target.agentId, target.page.after, EVENT_PAGE_LIMIT), target.page.before);
  return log === undefined ? { phase: "error", message: AGENT_UNREADABLE } : { phase: "ready", content: { kind: "agentlog", log } };
}

/** The read of a sub-agent target; undefined for any other target. */
export function readAgentTarget(port: AgentReadPort, target: ViewerTarget): Promise<ViewerLoad> | undefined {
  if (target.kind !== "agent" && target.kind !== "agentlog") return undefined;
  const { agentPage } = port;
  if (agentPage === undefined) return Promise.resolve({ phase: "error", message: OFFLINE_NEEDS });
  return target.kind === "agent" ? readFacts(port, agentPage, target) : readEvents(agentPage, target);
}
