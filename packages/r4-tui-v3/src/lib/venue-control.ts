/**
 * Texts and decisions of the D-09 venue verbs `pause` / `resume` (SH-V1,
 * decisions 2026-11-24 SH-D7), shared by the console
 * (commands/venue-controls.ts) and the VS Code venue host. Pure: no store,
 * no bridge.
 *
 * ADR-065 keeps chat-level pause out: a pause is job-level, so the verbs
 * exist only for a session whose turns run on a venue (`frontend`).
 */

import { parseVenueError } from "./venue-runtime";

export type VenueControlVerb = "pause" | "resume";

/** Same budget as bridge_server's POST (60 s) plus the bridge hop. */
export const VENUE_CONTROL_TIMEOUT_MS = 75_000;

export const LOCAL_SESSION_REFUSAL =
  "this session runs locally — pause and resume are venue (job-level) verbs; " +
  "a local chat has no pause (ADR-065). /venue start runs it on the server";

const DONE_NOTICE: Record<VenueControlVerb, string> = {
  pause:
    "remote session paused — the worker waits between turns; the sandbox and its lease stay up " +
    "(queued turns wait too) · /venue resume",
  resume: "remote session resumed — the worker takes queued turns again",
};

/** The notice after the server accepted the verb (`sessionId`: a named one). */
export function venueControlNotice(verb: VenueControlVerb, sessionId?: string): string {
  return DONE_NOTICE[verb] + (sessionId ? " (" + sessionId.slice(0, 8) + ")" : "");
}

/** The server's words, re-told: a conflict names the state it refused from. */
export function venueControlError(verb: VenueControlVerb, text: string): string {
  const parsed = parseVenueError(text);
  if (parsed?.code === "not_found") return "venue " + verb + ": no remote runtime for this session (/venue start)";
  if (parsed?.code === "conflict") return "venue " + verb + " refused: " + parsed.message;
  return "venue " + verb + " failed: " + (parsed?.message || text);
}

/** A named session id may be any of the user's venue sessions; without one,
 *  the current session must run on a venue. */
export function venueControlRefusal(sessionId: string | undefined, remote: boolean): string | null {
  return !sessionId && !remote ? LOCAL_SESSION_REFUSAL : null;
}
