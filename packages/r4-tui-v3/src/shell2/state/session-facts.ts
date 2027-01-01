/**
 * What the bridge's replies say about the session beyond the view contract
 * (shell2 parity, 2026-12-04, lane L3): the credential (CN5), the sandbox
 * (C7), the web-access choice (C6), the workflow arm (G6) and the remote
 * runtime's state and phase (C1–C3). The footer's exceptions and the remote
 * watch read them. Pure: `absorbReply` returns new facts.
 *
 * Sources, all `{id, ok: true, result}` lines of the wire:
 * - a state snapshot (`initialize`, `load_session`, `get_state`) and every
 *   reply that carries one as `state` (`send_message`,
 *   `dispatch_slash_command`, `session.truncate`, `session.venue_sync`):
 *   `session.{venue, venue_runtime, web_access, sandbox, workflow_armed}`
 *   and `config.credential`, `config.username`;
 * - `session.sandbox_get` / `session.sandbox_set`: `sandbox`;
 * - `session.venue_sync`: `runtime.phase`, `venue_state`;
 * - `set_workflow_armed`: `workflow_armed`.
 *
 * A session block of another session is not read; the credential is the
 * process's, whatever the session.
 *
 * Next-shell parity, 2026-12-24 (lane chrome): the facts the classic status
 * bar showed as permanent chips are read here and shown only when they are
 * off or about to matter (`factExceptions`): the connection's UMRS and HPC
 * checks (G09, `get_status`), the search backend of a Public session (G08,
 * `search_server.status`, `search_server_event`), the remote runtime's
 * state and lease (G10), a sandbox with no backend (G29), the git worktree
 * the session writes into (G13, `worktree_event`, `worktree.*`), coding
 * mode (slash A25) and who granted autopilot (G27). `absorbCall` reads a
 * reply by the method that asked for it, `absorbEvent` a one-way line.
 */

import { mapWebAccess, needsWebChoice } from "../../lib/web-access";
import { type SearchBackend, searchBackend } from "../../lib/web-status";

type Rec = Record<string, unknown>;

export interface SessionFacts {
  /** The session the session fields belong to. */
  sid: string;
  /** `jwt` | `api-key` | `none`; "" when no reply said. */
  credential: string;
  /** The account signed in (`config.username`); "" when no reply named one. */
  username: string;
  venue: string;
  /** The remote runtime row: `running`, `paused`, `stopped`, …; "" when none. */
  venueState: string;
  /** The worker's phase: `idle`, `running`, `awaiting_user`, …; "" when none. */
  venuePhase: string;
  /** `on` | `off`; "" when the bridge predates ADR-101. */
  sandboxMode: string;
  workflowArmed: boolean;
  /** The raw `web_access` block; undefined when the bridge predates RS-1. */
  webAccess: unknown;
  /** The remote runtime's lease ends then (epoch ms); null: none known. */
  leaseUntil: number | null;
  /** The bridge has a sandbox backend; true until a reply says it has none. */
  sandboxAvailable: boolean;
  /** `server`: the organisation's policy granted autopilot; "" otherwise. */
  trustSource: string;
  /** The id of the git worktree the session writes into; "" when none. */
  worktree: string;
  /** Coding mode (the `code` skill) is on. */
  coding: boolean;
  /** What `web_search` would reach; `unknown` until a status read. Process-wide. */
  searchBackend: SearchBackend;
  /** The services the last `get_status` named as down (`umrs`, `hpc`). Process-wide. */
  down: readonly string[];
}

const SESSION_DEFAULTS = {
  venue: "",
  venueState: "",
  venuePhase: "",
  sandboxMode: "",
  workflowArmed: false,
  webAccess: undefined,
  leaseUntil: null,
  sandboxAvailable: true,
  trustSource: "",
  worktree: "",
  coding: false,
} as const;

export function emptyFacts(): SessionFacts {
  return { sid: "", credential: "", username: "", ...SESSION_DEFAULTS, searchBackend: "unknown", down: [] };
}

function isRec(value: unknown): value is Rec {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function rec(value: unknown): Rec {
  return isRec(value) ? value : {};
}

function str(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

/** The session facts start again for a session not seen before; what
 * belongs to the process (the account, the connection, the search
 * backend) stays. */
function forSession(facts: SessionFacts, sid: string): SessionFacts {
  if (facts.sid === sid) return facts;
  return { ...facts, ...SESSION_DEFAULTS, sid };
}

/** `2026-12-24T10:00:00Z` → epoch ms; null for no stamp or a bad one. */
function stampMs(value: unknown): number | null {
  const ms = typeof value === "string" && value !== "" ? Date.parse(value) : Number.NaN;
  return Number.isFinite(ms) ? ms : null;
}

function venueRuntime(facts: SessionFacts, session: Rec): SessionFacts {
  if (!Object.hasOwn(session, "venue_runtime")) return facts;
  const runtime = rec(session.venue_runtime);
  return { ...facts, venueState: str(runtime.state, ""), venuePhase: str(runtime.phase, ""), leaseUntil: stampMs(runtime.lease_expires_at) };
}

/** `sandbox: {mode, available}` of a snapshot or of `session.sandbox_*`. */
function sandboxFacts(facts: SessionFacts, sandbox: unknown): SessionFacts {
  if (!isRec(sandbox)) return facts;
  return { ...facts, sandboxMode: str(sandbox.mode, ""), sandboxAvailable: sandbox.available !== false };
}

function sessionBlock(facts: SessionFacts, session: Rec): SessionFacts {
  const next: SessionFacts = { ...facts, venue: str(session.venue, facts.venue) };
  if (typeof session.workflow_armed === "boolean") next.workflowArmed = session.workflow_armed;
  if (Object.hasOwn(session, "web_access")) next.webAccess = session.web_access;
  // An empty string clears it: the session left autopilot (ADR-104).
  if (typeof session.trust_source === "string") next.trustSource = session.trust_source;
  return venueRuntime(sandboxFacts(next, session.sandbox), session);
}

function sessionOf(result: Rec): Rec | undefined {
  if (isRec(result.session)) return result.session;
  const state = rec(result.state);
  return isRec(state.session) ? state.session : undefined;
}

function configOf(result: Rec): Rec {
  return isRec(result.config) ? result.config : rec(rec(result.state).config);
}

/** The account after a reply with the credential kind `credential`: the
 * one it names; else the one already known, while the kind is the same
 * (UX review 2026-12-30, rubric-26: a reply whose config named no account
 * emptied it, and the header changed between `project` and
 * `account@project` from one frame to the next). A sign-out (`none`) or
 * another kind without a name clears it: the bridge names the account
 * with every login token and never with an API key, so a name kept across
 * a change of kind would be the earlier account's. */
function accountOf(facts: SessionFacts, credential: string, named: unknown): string {
  const name = str(named, "").trim();
  if (name !== "") return name;
  return credential !== "none" && credential === facts.credential ? facts.username : "";
}

/** The credential kind and the account of a reply that carries a config;
 * a reply without one changes neither. */
function identity(facts: SessionFacts, result: Rec): SessionFacts {
  const config = configOf(result);
  if (typeof config.credential !== "string") return facts;
  return { ...facts, credential: config.credential, username: accountOf(facts, config.credential, config.username) };
}

/** `✓ signed in as mnagaso`: the credential was `none` before the reply
 * and is one now (the footer's `signed out` goes at the same moment); ""
 * for every other reply. */
export function signedInNotice(before: string, facts: SessionFacts): string {
  if (before !== "none" || facts.credential === "none" || facts.credential === "") return "";
  return facts.username === "" ? "✓ signed in" : `✓ signed in as ${facts.username}`;
}

/** The flat answers of the sandbox, venue_sync and workflow-arm verbs. */
function flatAnswers(facts: SessionFacts, result: Rec, now: number): SessionFacts {
  const next = sandboxFacts({ ...facts }, result.sandbox);
  if (isRec(result.runtime)) next.venuePhase = str(result.runtime.phase, "");
  if (typeof result.venue_state === "string") next.venueState = result.venue_state;
  if (typeof result.workflow_armed === "boolean") next.workflowArmed = result.workflow_armed;
  // `session.web_access_set` answers the stored choice flat (review F11).
  if (Object.hasOwn(result, "web_access")) next.webAccess = result.web_access;
  // `session.venue_sync` / `venue_status`: the seconds the lease has left.
  if (typeof result.lease_remaining_sec === "number") next.leaseUntil = now + Math.max(0, result.lease_remaining_sec) * 1000;
  return next;
}

/** The facts after one ok reply of the session `sid` (the session on
 * screen after that reply was projected). `now` dates a lease that the
 * reply gives in seconds. */
export function absorbReply(facts: SessionFacts, result: unknown, sid: string, now = Date.now()): SessionFacts {
  if (!isRec(result) || sid === "") return facts;
  let next = forSession(facts, sid);
  next = identity(next, result);
  const session = sessionOf(result);
  if (session !== undefined && session.id === sid) next = sessionBlock(next, session);
  return flatAnswers(next, result, now);
}

// ── replies read by their method, and one-way lines (2026-12-24) ────────────

/** A readiness check that is one of the two services, by the name the
 * server gives it (`pages/status.ts` `SERVICE_CHECKS`). */
const SERVICES: ReadonlyArray<readonly [string, RegExp]> = [
  ["umrs", /umrs/iu],
  ["hpc", /hpc|slurm/iu],
];
/** A check's state that is fine, and one that says nothing either way.
 * Every other word is the service not answering: the gateway words it
 * freely (`unreachable`, `not ready: postgres`, `http 503`). */
const GOOD_STATES: ReadonlySet<string> = new Set(["ok", "ready", "up", "healthy", "true", "connected", "running"]);
const SILENT_STATES: ReadonlySet<string> = new Set(["", "skipped", "disabled", "unknown", "not configured", "not reported", "n/a", "none"]);
const READINESS_MAPS: readonly string[] = ["checks", "components"];

function checkState(value: unknown): string {
  const raw = isRec(value) ? (value.status ?? value.state ?? value.ok) : value;
  return String(raw ?? "").trim().toLowerCase();
}

function downChecks(readiness: Rec): string[] {
  const entries = READINESS_MAPS.flatMap((key) => Object.entries(rec(readiness[key])));
  const isDown = (state: string): boolean => !GOOD_STATES.has(state) && !SILENT_STATES.has(state);
  const bad = entries.filter(([, value]) => isDown(checkState(value))).map(([name]) => name);
  return SERVICES.filter(([, pattern]) => bad.some((name) => pattern.test(name))).map(([label]) => label);
}

/** `get_status`: which of UMRS and HPC the gateway's readiness names as down. */
function statusFacts(facts: SessionFacts, result: Rec): SessionFacts {
  return isRec(result.readiness) ? { ...facts, down: downChecks(result.readiness) } : facts;
}

function worktreeId(row: unknown): string {
  return isRec(row) ? str(row.id, "") : "";
}

/** `worktree.list`: `current` names the worktree the bridge's directory
 * is in (a session started with `r4 --worktree NAME`), when it is one of
 * the rows; anything else is no worktree. */
function listedWorktree(facts: SessionFacts, result: Rec): SessionFacts {
  if (typeof result.current !== "string") return facts;
  const rows = Array.isArray(result.worktrees) ? result.worktrees : [];
  const known = rows.some((row) => worktreeId(row) === result.current);
  return { ...facts, worktree: known ? result.current : "" };
}

const CODE_SKILL = /^\/skills\s+(on|off)\s+code\s*$/u;

/** `/code on|off` goes out as `/skills on|off code` (the frozen
 * `handleCodeCommand`); an answered one switches coding mode. */
function codingFacts(facts: SessionFacts, params: Rec): SessionFacts {
  const verb = CODE_SKILL.exec(str(params.command, "").trim())?.[1];
  return verb === undefined ? facts : { ...facts, coding: verb === "on" };
}

type CallReader = (facts: SessionFacts, result: Rec, params: Rec) => SessionFacts;

const CALL_READERS: Readonly<Record<string, CallReader>> = {
  get_status: statusFacts,
  "search_server.status": (facts, result) => ({ ...facts, searchBackend: searchBackend(result) }),
  "search_server.down": (facts) => ({ ...facts, searchBackend: "unknown" }),
  "worktree.enter": (facts, result) => (result.ok === true ? { ...facts, worktree: worktreeId(result.worktree) } : facts),
  "worktree.exit": (facts, result) => (result.ok === true ? { ...facts, worktree: "" } : facts),
  "worktree.list": listedWorktree,
  dispatch_slash_command: (facts, _result, params) => codingFacts(facts, params),
};

/** The facts after the ok reply of `method`: what a reply means only by
 * the call it answers (a worktree, the search backend, the connection). */
export function absorbCall(facts: SessionFacts, method: string, params: unknown, result: unknown): SessionFacts {
  const read = Object.hasOwn(CALL_READERS, method) ? CALL_READERS[method] : undefined;
  return read && isRec(result) ? read(facts, result, rec(params)) : facts;
}

/** `search_server_event`: a start's progress, then its end. */
function searchEvent(facts: SessionFacts, event: Rec): SessionFacts {
  if (event.phase === "progress") return { ...facts, searchBackend: "starting" };
  return { ...facts, searchBackend: event.phase === "done" ? "up" : "down" };
}

/** `worktree_event`: the user, the agent or auto mode entered or left one. */
function worktreeEvent(facts: SessionFacts, event: Rec): SessionFacts {
  if (event.ok !== true) return facts;
  return { ...facts, worktree: event.action === "enter" ? worktreeId(event.worktree) : "" };
}

/** The facts after a one-way line of the wire (`{search_server_event: …}`). */
export function absorbEvent(facts: SessionFacts, line: unknown): SessionFacts {
  if (!isRec(line)) return facts;
  if (isRec(line.search_server_event)) return searchEvent(facts, line.search_server_event);
  if (isRec(line.worktree_event)) return worktreeEvent(facts, line.worktree_event);
  return facts;
}

/** ADR-099 D-2: the session has no web-access choice yet, so the first
 * message must wait for one (`lib/web-access.ts` `needsWebChoice`). */
export function webChoiceNeeded(facts: SessionFacts): boolean {
  return needsWebChoice(mapWebAccess(facts.webAccess), facts.venueState);
}

function isLocal(facts: SessionFacts): boolean {
  return facts.venue === "local" || facts.venue === "";
}

/** `sandbox unavailable`: on or off, this system has no backend for it
 * (audit G29; the classic chip said `sbx:n/a`); else `sandbox off`. */
function sandboxException(facts: SessionFacts): string[] {
  if (!isLocal(facts) || facts.sandboxMode === "") return [];
  if (!facts.sandboxAvailable) return ["sandbox unavailable"];
  return facts.sandboxMode === "off" ? ["sandbox off"] : [];
}

/** Under this much lease left the footer counts it down (classic
 * `lib/venue-runtime.ts`: the chip warned under 5 minutes). */
export const LEASE_SHORT_MS = 300_000;

/** `lease 4m`, `lease 45s`, `lease over`. */
export function leaseText(leftMs: number): string {
  if (leftMs <= 0) return "lease over";
  return leftMs < 60_000 ? `lease ${Math.ceil(leftMs / 1000)}s` : `lease ${Math.floor(leftMs / 60_000)}m`;
}

const VENUE_TROUBLE: ReadonlySet<string> = new Set(["paused", "failed"]);

/** The remote runtime, only when it matters (audit G10): it is paused or
 * failed, or its lease runs out within `LEASE_SHORT_MS`. */
function venueExceptions(facts: SessionFacts, now: number): string[] {
  if (isLocal(facts)) return [];
  const out = VENUE_TROUBLE.has(facts.venueState) ? [`venue ${facts.venueState}`] : [];
  const left = facts.leaseUntil === null ? Number.POSITIVE_INFINITY : facts.leaseUntil - now;
  return facts.venueState === "running" && left < LEASE_SHORT_MS ? [...out, leaseText(left)] : out;
}

const NO_BACKEND: ReadonlySet<string> = new Set(["down", "none"]);
export const NO_SEARCH = "web: no search backend";

/** Public web access with nothing behind `web_search` (audit G08): the
 * tool would refuse. A remote session searches on the server. */
function searchException(facts: SessionFacts): string[] {
  const publicWeb = mapWebAccess(facts.webAccess)?.mode === "public";
  return publicWeb && isLocal(facts) && NO_BACKEND.has(facts.searchBackend) ? [NO_SEARCH] : [];
}

/** The search backend matters to this session: a status read is worth it. */
export function searchMatters(facts: SessionFacts): boolean {
  return isLocal(facts) && mapWebAccess(facts.webAccess)?.mode === "public";
}

/** The footer exceptions these facts make: only what is wrong, armed, or
 * a place the user must keep in mind. The core orders and fits them
 * (`render/chrome.ts` `EXCEPTION_ORDER`). */
export function factExceptions(facts: SessionFacts, now = Date.now()): string[] {
  return [
    ...facts.down.map((service) => `${service} down`),
    ...(facts.credential === "none" ? ["signed out"] : []),
    ...venueExceptions(facts, now),
    ...sandboxException(facts),
    ...searchException(facts),
    ...(facts.workflowArmed ? ["workflow arm on"] : []),
    ...(facts.worktree === "" ? [] : [`wt:${facts.worktree}`]),
    ...(facts.coding ? ["coding"] : []),
  ];
}

/** `(policy)` after `autopilot` when the organisation's policy granted it
 * (audit G27; classic `lib/mode-badge.ts`); "" otherwise. */
export function modeNote(facts: SessionFacts, mode: string): string {
  return mode === "autopilot" && facts.trustSource === "server" ? "(policy)" : "";
}

/** The remote runtime waits on this console: a question or an approval. */
export function remoteWaiting(facts: SessionFacts): boolean {
  return facts.venuePhase === "awaiting_user" || facts.venuePhase === "awaiting_approval";
}
