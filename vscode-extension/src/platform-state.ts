/**
 * What the R4 platform answered when the model list was asked for (review
 * 2026-12-30, D4): no sign-in, a sign-in the platform refused, a platform
 * that did not answer, an answer with no ready model, and ready models are
 * five different facts. One boolean could not say them: a signed-in user
 * with no ready endpoint was told to sign in. Pure.
 */

export type PlatformState = "signed-out" | "expired" | "unreachable" | "no-model" | "ready";

export interface SourceAnswers {
  /** Sources the user has (signed in to, or configured). */
  sources: number;
  /** Sources that answered the model list. */
  answered: number;
  /** Sources that refused the saved credentials (HTTP 401 or 403). */
  rejected: number;
  /** Ready models over all the sources that answered. */
  ready: number;
}

/** A source that refused the credentials, as against one that did not answer. */
export function isAuthRejection(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status;
  return status === 401 || status === 403;
}

export function platformStateOf(answers: SourceAnswers): PlatformState {
  if (answers.sources === 0) return "signed-out";
  if (answers.answered === 0) return answers.rejected > 0 ? "expired" : "unreachable";
  return answers.ready > 0 ? "ready" : "no-model";
}

/** Sources whose saved sign-in was refused while another source answered:
 * the state is then the answer's ("ready", "no-model"), and this count keeps
 * the refused sign-in in sight with its step (it was hidden as soon as one
 * other source answered). 0 when none answered: the state says "expired". */
export function reauthSources(answers: SourceAnswers): number {
  return answers.answered > 0 ? answers.rejected : 0;
}

/** The older `connected` flag of the inventory message: a platform answered. */
export function platformAnswered(state: PlatformState): boolean {
  return state === "ready" || state === "no-model";
}
