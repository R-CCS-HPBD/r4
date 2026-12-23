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
 */

import { mapWebAccess, needsWebChoice } from "../../lib/web-access";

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
}

export function emptyFacts(): SessionFacts {
  return { sid: "", credential: "", username: "", venue: "", venueState: "", venuePhase: "", sandboxMode: "", workflowArmed: false, webAccess: undefined };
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

/** The session facts start again for a session not seen before. */
function forSession(facts: SessionFacts, sid: string): SessionFacts {
  if (facts.sid === sid) return facts;
  return { ...emptyFacts(), credential: facts.credential, username: facts.username, sid };
}

function venueRuntime(facts: SessionFacts, session: Rec): SessionFacts {
  if (!Object.hasOwn(session, "venue_runtime")) return facts;
  const runtime = rec(session.venue_runtime);
  return { ...facts, venueState: str(runtime.state, ""), venuePhase: str(runtime.phase, "") };
}

function sessionBlock(facts: SessionFacts, session: Rec): SessionFacts {
  const next: SessionFacts = { ...facts, venue: str(session.venue, facts.venue) };
  if (typeof session.workflow_armed === "boolean") next.workflowArmed = session.workflow_armed;
  if (Object.hasOwn(session, "web_access")) next.webAccess = session.web_access;
  if (isRec(session.sandbox)) next.sandboxMode = str(session.sandbox.mode, "");
  return venueRuntime(next, session);
}

function sessionOf(result: Rec): Rec | undefined {
  if (isRec(result.session)) return result.session;
  const state = rec(result.state);
  return isRec(state.session) ? state.session : undefined;
}

function configOf(result: Rec): Rec {
  return isRec(result.config) ? result.config : rec(rec(result.state).config);
}

/** The credential kind and the account of a reply that carries a config;
 * a reply without one changes neither. */
function identity(facts: SessionFacts, result: Rec): SessionFacts {
  const config = configOf(result);
  if (typeof config.credential !== "string") return facts;
  return { ...facts, credential: config.credential, username: str(config.username, "") };
}

/** The flat answers of the sandbox, venue_sync and workflow-arm verbs. */
function flatAnswers(facts: SessionFacts, result: Rec): SessionFacts {
  const next = { ...facts };
  if (isRec(result.sandbox)) next.sandboxMode = str(result.sandbox.mode, "");
  if (isRec(result.runtime)) next.venuePhase = str(result.runtime.phase, "");
  if (typeof result.venue_state === "string") next.venueState = result.venue_state;
  if (typeof result.workflow_armed === "boolean") next.workflowArmed = result.workflow_armed;
  // `session.web_access_set` answers the stored choice flat (review F11).
  if (Object.hasOwn(result, "web_access")) next.webAccess = result.web_access;
  return next;
}

/** The facts after one ok reply of the session `sid` (the session on
 * screen after that reply was projected). */
export function absorbReply(facts: SessionFacts, result: unknown, sid: string): SessionFacts {
  if (!isRec(result) || sid === "") return facts;
  let next = forSession(facts, sid);
  next = identity(next, result);
  const session = sessionOf(result);
  if (session !== undefined && session.id === sid) next = sessionBlock(next, session);
  return flatAnswers(next, result);
}

/** ADR-099 D-2: the session has no web-access choice yet, so the first
 * message must wait for one (`lib/web-access.ts` `needsWebChoice`). */
export function webChoiceNeeded(facts: SessionFacts): boolean {
  return needsWebChoice(mapWebAccess(facts.webAccess), facts.venueState);
}

/** The footer exceptions these facts make: only what is wrong or armed. */
export function factExceptions(facts: SessionFacts): string[] {
  const out: string[] = [];
  if (facts.credential === "none") out.push("signed out");
  if (facts.sandboxMode === "off" && (facts.venue === "local" || facts.venue === "")) out.push("sandbox off");
  if (facts.workflowArmed) out.push("workflow arm on");
  return out;
}

/** The remote runtime waits on this console: a question or an approval. */
export function remoteWaiting(facts: SessionFacts): boolean {
  return facts.venuePhase === "awaiting_user" || facts.venuePhase === "awaiting_approval";
}
