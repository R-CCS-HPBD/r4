/**
 * What a cancel answer knows, in words (ADR-139 D-5). The console's copy of
 * `r4/src/r4/cancel_state.py`: same states, same sentences (pinned by
 * `tests/cancel-state.test.ts`).
 *
 * A cancel that was answered means the cancel was requested, not that the
 * scheduler ended the work. UMRS says how far it got in `cancel_state` on its
 * cancel answers and on the `job.cancelled` event. Every place of the console
 * that reports a cancel takes its sentence from here, so none claims more
 * than the server knows. An older server sends no state: the sentence then
 * says only that the cancel was requested.
 */

export const CANCELLED = "cancelled";

const SENTENCES: ReadonlyMap<string, string> = new Map([
  ["cancel_requested", "Cancel requested; the work may still be running."],
  [
    "cancel_acknowledged",
    "The scheduler accepted the cancel; the end of the work is not confirmed yet, so it may still be running.",
  ],
  [CANCELLED, "Cancelled."],
]);
// No state (an older server, or a run that had already ended) and a state
// this console does not know: say what was done, nothing about the scheduler.
const UNKNOWN = "Cancel requested.";

/** The sentence a person reads for one `cancel_state`. */
export function cancelSentence(state: unknown): string {
  return (typeof state === "string" ? SENTENCES.get(state) : undefined) ?? UNKNOWN;
}

/** True for a named state other than `cancelled`: the work may still run. */
export function cancelUnconfirmed(state: unknown): boolean {
  return typeof state === "string" && state !== "" && state !== CANCELLED;
}
