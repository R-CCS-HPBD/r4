/**
 * Bounded text for the companion bridge's idle `job_notification` line
 * (ADR-105 D-5). Only the identifier and terminal status cross into the
 * transcript; result bodies and every other payload field are ignored.
 */

import { cancelSentence, cancelUnconfirmed } from "./cancel-state";
import { truncate } from "./text";

export type JobNotification = {
  job_id?: string;
  execution_id?: string;
  status?: string;
  /** ADR-139 D-5: how far a cancel got; absent from an older server. */
  cancel_state?: string;
};

const TERMINAL_STATUS_GLYPHS: ReadonlyMap<string, string> = new Map([
  ["succeeded", "✓"],
  ["completed", "✓"],
  ["failed", "⚠"],
  ["cancelled", "⚠"],
  ["lost", "⚠"],
]);
const MAX_JOB_ID_CHARS = 128;

/** Return one notice for a complete terminal event, or null when malformed.
 * A `cancelled` event with an unconfirmed `cancel_state` is not terminal. */
export function jobNotificationText(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const event = payload as JobNotification;
  const status = typeof event.status === "string" ? event.status : "";
  const glyph = TERMINAL_STATUS_GLYPHS.get(status);
  if (!glyph) return null;
  const jobId = typeof event.job_id === "string" ? event.job_id.trim() : "";
  const executionId = typeof event.execution_id === "string" ? event.execution_id.trim() : "";
  const id = jobId || executionId;
  if (!id) return null;
  // A cancel the scheduler has not confirmed is not the end of the work: say
  // how far it got instead of the status, which already reads `cancelled`.
  const words = cancelUnconfirmed(event.cancel_state) ? cancelSentence(event.cancel_state) : status;
  return `${glyph} job ${truncate(id, MAX_JOB_ID_CHARS)}: ${words}`;
}
