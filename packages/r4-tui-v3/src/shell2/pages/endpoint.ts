/**
 * Endpoints on the Compute page (next-shell parity wave, 2026-12-24; audit
 * rows IC-01, IC-02, IC-03): what one endpoint is, its row, its detail page
 * and what changed between two reads. Pure; never throws.
 *
 * The classic shell drew `model · status · tier` on the Infra row and an
 * overlay with the served model, `host:port (backend)`, tier, owner, URL,
 * source, cold start and the three times. It read them from
 * `r4 endpoint list --json`; the next shell reads the bridge.
 *
 * ## `endpointFacts(reply, state)`
 *
 * `reply` is `list_stoppable_endpoints` → `{ endpoints: [{ id, label,
 * status }] }`; `state` is a state snapshot (`get_state`), whose
 * `active_endpoints` are the gateway's own rows of the endpoints the session
 * knows (`instance_id`, `tier`, `owner_type`, `url`, `host`, `port`,
 * `backend`, `created_at`, `ready_at`, `expires_at`, …). The session reads
 * them when it runs a turn, so a session that has not run one has none.
 *
 * One `EndpointFacts` per plain-object entry of `reply.endpoints` with a
 * `text(id)` that is not "" (the first of two with one id). Each field is
 * read from the entry, else from the snapshot row of the same id, else
 * from the companion's `label`, which is the line
 * `<id>  <status>  model=<names> backend=<backend> <host>:<port>`. The
 * status is the entry's (the list is the newer read). What nobody reported
 * stays "" and the detail page says so.
 *
 * ## Rows (`endpointItems(reply, now)`)
 *
 * - `id` `endpoints:<id>`, `group` "endpoints", `state` of the status.
 * - `title`: the served model, else the id.
 * - `detail`: the id (when the title is the model), then `host:port (backend)`.
 * - `right`: the status, the tier, `expires in 47 m` (or `expired`).
 * - Enter opens the detail page; `.` offers `stop`.
 * A last row `endpoints:+start` ("start an endpoint") is added by
 * `startEndpointItem()`: Enter opens the list of models an endpoint can serve.
 *
 * ## Notices (`endpointNotices(before, after)`)
 *
 * What the classic poll said without being asked
 * (`lib/poll-event-effects.ts`): an endpoint that became ready, one that
 * failed, one that is new, one that is gone. `before` undefined (the first
 * read) says nothing.
 */

import { type StateKey, SEP, formatClock, formatDay, parseStamp } from "../../../../r4-console-core/src/render/index";
import { oneLine } from "../sessions/entry";
import { heading, knownRow, note, row, stateRow } from "./doc-kit";
import type { DocLine, PickerItem } from "./types";

export interface EndpointFacts {
  id: string;
  status: string;
  model: string;
  backend: string;
  /** `host:port`, or "". */
  address: string;
  tier: string;
  owner: string;
  url: string;
  source: string;
  createdAt: string;
  readyAt: string;
  expiresAt: string;
}

/** The row that starts an endpoint (IC-03). */
export const START_ENDPOINT_ID = "endpoints:+start";
export const START_ENDPOINT_TITLE = "start endpoint";

const READY: ReadonlySet<string> = new Set(["ready", "up", "healthy", "available", "running"]);
const PENDING: ReadonlySet<string> = new Set(["provisioning", "starting", "pending", "queued", "submitted", "degraded"]);
const FAILED: ReadonlySet<string> = new Set(["failed", "error", "unhealthy", "down"]);
const STOPPED: ReadonlySet<string> = new Set(["stopped", "cancelled", "canceled", "killed", "terminated", "expired"]);

type Rec = Record<string, unknown>;

function isRec(value: unknown): value is Rec {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return typeof value === "string" ? oneLine(value) : "";
}

/** The first group of `pattern` in the companion's label, or "". */
function labelPart(label: string, pattern: RegExp): string {
  return pattern.exec(label)?.[1] ?? "";
}

function addressOf(entry: Rec, label: string): string {
  const host = text(entry.host);
  const port = text(entry.port);
  if (host !== "" && port !== "" && port !== "0") return `${host}:${port}`;
  return labelPart(label, /\s(\S+:\d+)\s*$/u);
}

/** `?` and `unknown` are the companion's words for a value it has not. */
function known(value: string): string {
  return value === "?" || value.toLowerCase() === "unknown" ? "" : value;
}

/** The model an endpoint row names: one name, or the first of its list. */
function modelOf(row: Rec, label: string): string {
  const first = Array.isArray(row.models) ? text(row.models[0]) : "";
  return known(text(row.served_model_name) || text(row.model) || first || labelPart(label, /\bmodel=(\S+)/u));
}

function factsOf(entry: unknown, rich: ReadonlyMap<string, Rec>): EndpointFacts | null {
  if (!isRec(entry)) return null;
  const id = text(entry.id);
  if (id === "") return null;
  const label = text(entry.label);
  const row: Rec = { ...rich.get(id), ...entry };
  return {
    id,
    status: text(entry.status),
    model: modelOf(row, label),
    backend: known(text(row.backend) || labelPart(label, /\bbackend=(\S+)/u)),
    address: addressOf(row, label),
    tier: text(row.tier),
    owner: text(row.owner_type),
    url: text(row.url),
    source: text(row.source_name) || text(row.source),
    createdAt: text(row.created_at),
    readyAt: text(row.ready_at),
    expiresAt: text(row.expires_at),
  };
}

/** The snapshot's `active_endpoints` by endpoint id. */
function richRows(state: unknown): Map<string, Rec> {
  const list = isRec(state) && Array.isArray(state.active_endpoints) ? state.active_endpoints : [];
  const rows = new Map<string, Rec>();
  for (const entry of list) {
    if (!isRec(entry)) continue;
    const id = text(entry.instance_id) || text(entry.id) || text(entry.job_id);
    if (id !== "" && !rows.has(id)) rows.set(id, entry);
  }
  return rows;
}

export function endpointFacts(reply: unknown, state?: unknown): EndpointFacts[] {
  const list = isRec(reply) && Array.isArray(reply.endpoints) ? reply.endpoints : [];
  const rich = richRows(state);
  const seen = new Set<string>();
  const facts: EndpointFacts[] = [];
  for (const entry of list) {
    const one = factsOf(entry, rich);
    if (one === null || seen.has(one.id)) continue;
    seen.add(one.id);
    facts.push(one);
  }
  return facts;
}

export function endpointState(status: string): StateKey {
  const word = status.toLowerCase();
  if (READY.has(word)) return "done";
  if (PENDING.has(word)) return "running";
  if (FAILED.has(word)) return "failed";
  return STOPPED.has(word) ? "stopped" : "waiting";
}

/** An endpoint on its way: the watch keeps asking while there is one. */
export function isPending(status: string): boolean {
  return endpointState(status) === "running";
}

/** `47 m`, `3 h 12 m`, `2 d 4 h`: a span of time in two units at most. */
export function spanText(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 === 0 ? `${hours} h` : `${hours} h ${minutes % 60} m`;
  return hours % 24 === 0 ? `${Math.floor(hours / 24)} d` : `${Math.floor(hours / 24)} d ${hours % 24} h`;
}

/** `expires in 47 m`, `expired`, or "" when the endpoint names no expiry. */
export function expiryText(expiresAt: string, now: number): string {
  const at = parseStamp(expiresAt);
  if (at === undefined) return "";
  return at <= now ? "expired" : `expires in ${spanText(at - now)}`;
}

/** `47 m left`, `expired`, or "": the expiry as a row's right column has
 * room for it (a page beside the chat is 45 columns). */
export function leftText(expiresAt: string, now: number): string {
  const at = parseStamp(expiresAt);
  if (at === undefined) return "";
  return at <= now ? "expired" : `${spanText(at - now)} left`;
}

function join(parts: readonly string[]): string {
  return parts.filter((part) => part !== "").join(SEP);
}

/** `node12:8000 (slurm)`, or the part there is. */
export function addressText(facts: EndpointFacts): string {
  if (facts.address === "") return facts.backend;
  return facts.backend === "" ? facts.address : `${facts.address} (${facts.backend})`;
}

export function endpointItem(facts: EndpointFacts, now: number): PickerItem {
  return {
    id: `endpoints:${facts.id}`,
    group: "endpoints",
    title: facts.model === "" ? facts.id : facts.model,
    state: endpointState(facts.status),
    // The tier first: the detail is the column a narrow page cuts.
    detail: join([facts.tier, facts.model === "" ? "" : facts.id, addressText(facts)]),
    right: join([facts.status, leftText(facts.expiresAt, now)]),
    actions: ["stop"],
  };
}

export function endpointItems(reply: unknown, now = 0, state?: unknown): PickerItem[] {
  return endpointFacts(reply, state).map((facts) => endpointItem(facts, now));
}

/** The row under the endpoints that starts one: Enter lists the models. */
export function startEndpointItem(): PickerItem {
  return { id: START_ENDPOINT_ID, group: "endpoints", title: START_ENDPOINT_TITLE, detail: "pick a model to serve", right: "", extra: true };
}

// ── the detail page ───────────────────────────────────────────────────────

/** `Dec 24 10:00`, on the user's clock; "" when it is no time. */
function stampText(at: string, now: number, tz: number): string {
  const ms = parseStamp(at);
  return ms === undefined ? "" : `${formatDay(ms, now, tz)} ${formatClock(ms, tz)}`;
}

/** `42 s`: ready minus created, only when the endpoint gave both. */
export function coldStartText(facts: EndpointFacts): string {
  const created = parseStamp(facts.createdAt);
  const ready = parseStamp(facts.readyAt);
  if (created === undefined || ready === undefined || ready < created) return "";
  return `${Math.round((ready - created) / 1000)} s`;
}

function expiryRow(facts: EndpointFacts, now: number, tz: number): DocLine[] {
  const at = stampText(facts.expiresAt, now, tz);
  if (at === "") return [];
  const left = expiryText(facts.expiresAt, now).replace(/^expires /u, "");
  return [row("expires", `${at} (${left})`, left === "expired" ? "failed" : undefined)];
}

/** What the bridge row does not carry yet, so the page is not silent about it. */
export const ENDPOINT_PARTIAL = "no tier, owner, url or times known yet: the session reads them when it runs a turn";

function reportedMore(facts: EndpointFacts): boolean {
  return [facts.tier, facts.owner, facts.url, facts.createdAt, facts.expiresAt].some((one) => one !== "");
}

/** The detail page of one endpoint (IC-01). */
export function endpointDetailLines(facts: EndpointFacts, now: number, tz = 0): DocLine[] {
  return [
    heading(`Endpoint ${facts.id}`),
    row("served model", facts.model === "" ? "not reported" : facts.model, facts.model === "" ? "dim" : undefined),
    stateRow("status", facts.status === "" ? "not reported" : facts.status),
    ...knownRow("address", addressText(facts)),
    ...knownRow("tier", join([facts.tier, facts.owner === "" ? "" : `owner ${facts.owner}`])),
    ...knownRow("url", facts.url),
    ...knownRow("source", facts.source),
    ...knownRow("cold start", coldStartText(facts)),
    ...knownRow("created", stampText(facts.createdAt, now, tz)),
    ...knownRow("ready", stampText(facts.readyAt, now, tz)),
    ...expiryRow(facts, now, tz),
    ...(reportedMore(facts) ? [] : [[], note(ENDPOINT_PARTIAL)]),
  ];
}

/** The page of an endpoint that is no longer listed. */
export function endpointGoneLines(id: string): DocLine[] {
  return [heading(`Endpoint ${id}`), note("this endpoint is no longer listed (stopped or expired)")];
}

// ── what changed between two reads ────────────────────────────────────────

function nameOf(facts: EndpointFacts): string {
  return facts.model === "" ? facts.id : `${facts.model} (${facts.id})`;
}

/** The notice of one endpoint against what it was; "" for none. A notice
 * that reports trouble starts with the failed mark's word so the toast
 * stays until a key (`nav.ts` `isErrorToast` reads `failed`). */
function changeNotice(was: EndpointFacts | undefined, now: EndpointFacts): string {
  const state = endpointState(now.status);
  if (was !== undefined && endpointState(was.status) === state) return "";
  if (state === "done") return `endpoint ready: ${nameOf(now)}`;
  if (state === "failed") return `endpoint failed: ${nameOf(now)}${SEP}${now.status}`;
  return was === undefined ? `endpoint created: ${nameOf(now)}${SEP}${now.status || "status unknown"}` : "";
}

/** One line per endpoint that changed since `before`; [] on the first read. */
export function endpointNotices(before: readonly EndpointFacts[] | undefined, after: readonly EndpointFacts[]): string[] {
  if (before === undefined) return [];
  const old = new Map(before.map((one) => [one.id, one]));
  const changed = after.map((one) => changeNotice(old.get(one.id), one)).filter((line) => line !== "");
  const ids = new Set(after.map((one) => one.id));
  const removed = before.filter((one) => !ids.has(one.id)).map((one) => `endpoint removed: ${nameOf(one)}`);
  return [...changed, ...removed];
}
