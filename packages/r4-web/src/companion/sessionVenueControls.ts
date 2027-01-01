/**
 * Eligibility for worker-venue controls on a server session snapshot.
 *
 * Chat and local sessions have no venue pause/resume control. Missing,
 * terminal, and unrecognised snapshot states fail closed.
 */

import type { CompanionSession } from "./sessions";

export type SessionVenueControl = "pause" | "resume";

/** The one venue action appropriate for this snapshot, if any. */
export function sessionVenueControl(
  session: Pick<CompanionSession, "venue" | "state">,
): SessionVenueControl | null {
  if (session.venue !== "frontend") return null;
  if (session.state === "ongoing" || session.state === "running") return "pause";
  if (session.state === "paused") return "resume";
  return null;
}
