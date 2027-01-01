/**
 * The bridge's `list_sessions` reply as `SessionEntry` rows (task s5-01).
 * Pure and defensive: the reply comes off the wire, so every field is read
 * by type and a row that cannot be used is dropped, never thrown on.
 *
 * Wire row (src/bridge/rpc-types.gen.ts, `SessionListRow`): `id`, `name`,
 * `created_at`, `updated_at`, `model`, `project_id`, `archived_at`,
 * `pinned`, `venue`, `state`, `turn_count`, `session_kind`, `sync`,
 * `parent_session_id`, `agent_id`, `subagent_status`.
 *
 * 2026-12-24 (audit compute IC-19, IC-21, IC-26): `sync` and `created_at`
 * are read; a child session is a row when the list asked for children; the
 * reply's word on the server's journal is `listFacts`.
 */

import { oneLine } from "./entry";
import { type ListFacts, type ListQuery, type RemoteStatus, type SessionEntry, UNNAMED } from "./types";

const ZONE_AT_END = /(?:[zZ]|[+-]\d{2}:?\d{2})$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringField(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function parseTimeString(value: string): number | undefined {
  const text = value.trim();
  if (text === "") return undefined;
  const iso = ZONE_AT_END.test(text) ? text : `${text}Z`;
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? undefined : parsed;
}

function entryTitle(value: unknown): string {
  return stringField(value) === "" ? UNNAMED : oneLine(stringField(value)) || UNNAMED;
}

function turnCount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

/**
 * A wire time as epoch milliseconds; undefined when it is not a time.
 *
 * - A string is an ISO date-time. One that names no zone (no `Z`, no
 *   `+hh:mm` / `-hhmm` at its end) is read as UTC. Blank or unparseable:
 *   undefined.
 * - A finite number above 0 is epoch seconds when it is below 1e11, else
 *   epoch milliseconds. 0, a negative number, NaN, Infinity: undefined.
 * - Anything else: undefined.
 */
export function parseTime(value: unknown): number | undefined {
  if (typeof value === "string") return parseTimeString(value);
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  return value < 1e11 ? value * 1000 : value;
}

/**
 * One wire row; null when it is not a conversation of the inbox.
 *
 * Null: `raw` is not a plain object; `id` is not a string or is blank; the
 * row is a child session (`session_kind === "subagent"`: a child is a Task,
 * not a session of the inbox) unless `children` is asked for, and then
 * every row that is not a child.
 *
 * Fields: `id` trimmed. `title` is `name` as one display-safe line
 * (`oneLine` of ./entry), `UNNAMED` when that is "" or `name` is not a
 * string. `project` is `project_id`, `model` and `venue` as they are; each
 * "" when not a string. `state` is trimmed and lower-cased; "" when not a
 * string. `updatedAt` is `parseTime(updated_at)`, else
 * `parseTime(created_at)`, else undefined. `turns` is `turn_count` floored
 * when it is a finite number above 0, else 0. `pinned` only when `pinned`
 * is exactly true. `archived` when `archived_at` is a non-blank string.
 */
export function parseEntry(raw: unknown, children = false): SessionEntry | null {
  if (!isRecord(raw)) return null;
  const id = stringField(raw.id).trim();
  if (id === "") return null;
  if ((raw.session_kind === "subagent") !== children) return null;

  return {
    id,
    title: entryTitle(raw.name),
    project: stringField(raw.project_id),
    model: stringField(raw.model),
    venue: stringField(raw.venue),
    state: stringField(raw.state).trim().toLowerCase(),
    updatedAt: parseTime(raw.updated_at) ?? parseTime(raw.created_at),
    turns: turnCount(raw.turn_count),
    pinned: raw.pinned === true,
    archived: stringField(raw.archived_at).trim() !== "",
    ...extras(raw, children),
  };
}

/** The optional fields: only the ones the row carries. */
function extras(raw: Record<string, unknown>, children: boolean): Partial<SessionEntry> {
  const sync = stringField(raw.sync).trim().toLowerCase();
  const createdAt = parseTime(raw.created_at);
  return {
    ...(sync === "" ? {} : { sync }),
    ...(createdAt === undefined ? {} : { createdAt }),
    ...(children ? childFields(raw) : {}),
  };
}

/** A child's lineage; its state is the sub-agent's own status word. */
function childFields(raw: Record<string, unknown>): Partial<SessionEntry> {
  const status = stringField(raw.subagent_status).trim().toLowerCase();
  return { child: true, parent: stringField(raw.parent_session_id), agent: stringField(raw.agent_id), ...(status === "" ? {} : { state: status }) };
}

/** What the reply says of the server's journal; undefined when it says
 * nothing (an older bridge). */
function remoteStatus(reply: Record<string, unknown>): RemoteStatus | undefined {
  if (typeof reply.remote_available !== "boolean") return undefined;
  return { available: reply.remote_available, reason: oneLine(stringField(reply.remote_reason)), mode: stringField(reply.sync_mode).trim().toLowerCase() };
}

/** The reply beside its rows: how many it carries, and the journal's state. */
export function listFacts(reply: unknown): ListFacts {
  if (!isRecord(reply)) return { count: 0 };
  const remote = remoteStatus(reply);
  return { count: Array.isArray(reply.sessions) ? reply.sessions.length : 0, ...(remote ? { remote } : {}) };
}

/**
 * Every usable row of a `list_sessions` reply, in the reply's order.
 *
 * The rows are `reply.sessions`; a reply that is not an object, or whose
 * `sessions` is not an array, gives []. A row `parseEntry` refuses is left
 * out. Of two rows with the same id the first stays.
 */
export function parseSessionList(reply: unknown, query: ListQuery = {}): SessionEntry[] {
  if (!isRecord(reply) || !Array.isArray(reply.sessions)) return [];

  const entries: SessionEntry[] = [];
  const seen = new Set<string>();
  for (const raw of reply.sessions) {
    const entry = parseEntry(raw, query.children === true);
    if (entry === null || seen.has(entry.id)) continue;
    seen.add(entry.id);
    entries.push(entry);
  }
  return entries;
}
