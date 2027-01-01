/**
 * How a turn ended, in words (UX review 2026-12-30, tui-classic-rubric-16):
 * a turn that ended in "[Chat unavailable] Rate limit exceeded: 429 …" was
 * followed by a green "✓ done (1 action)", its header said "chat down" for
 * what was a rate limit, and it had the colour of a normal reply. Pure.
 */

export const CHAT_UNAVAILABLE = "[Chat unavailable]";

/** True when the turn's last reply is the failure text, not an answer. */
export function turnFailed(finalText: string): boolean {
  return finalText.trimStart().startsWith(CHAT_UNAVAILABLE);
}

const FAILURE_LABELS: Array<{ label: string; when: RegExp }> = [
  { label: "gateway down", when: /LLM\/gateway network failed|handshake|_ssl/i },
  // No bare "quota": another error may mention the word ("reduce your
  // request quota of tokens") without being a rate limit.
  { label: "rate limited", when: /\b429\b|rate.?limit|too many requests/i },
  // The platform's own refusals ("Daily token limit reached (…)").
  { label: "limit reached", when: /limit reached/i },
  { label: "backend stopped", when: /bridge exited/i },
  { label: "model error", when: /provider returned a server error|closed the stream|sent no data/i },
];

/** The header label of a failed reply: what failed, not a blanket "chat
 * down". The leading ✗ marks it without relying on colour. */
export function failureLabel(content: string): string {
  const hit = FAILURE_LABELS.find((row) => row.when.test(content));
  return `✗ ${hit?.label ?? "failed"}`;
}

/** The completion tail of a turn that ran tools: "✓ done (…)" or, when the
 * turn's reply is a failure, "✗ turn failed (…)". */
export function turnTailText(failed: boolean, summary: string): string {
  const head = failed ? "✗ turn failed" : "✓ done";
  return summary ? `${head} (${summary})` : head;
}

/** Error types of a rate-limited turn (the model endpoint's 429, the
 * platform's own request quota). */
const RATE_LIMIT_TYPES = new Set(["RateLimitError", "QuotaRefusedError"]);

/** The next step of a rate-limited turn, in the console's own words and
 * commands. The server's hint read "check /quota first (owner-scoped
 * gauge), or switch models". */
export const RATE_LIMIT_NEXT_STEP =
  "Too many requests. Wait and send again, see your quota with /quota, or pick another model with /models.";

/** The recovery line under a failed turn: the console's own for a rate
 * limit, else the server's hint ("" when it sent none). */
export function nextStepLine(errorType: string | undefined, serverHint: string): string {
  return errorType && RATE_LIMIT_TYPES.has(errorType) ? RATE_LIMIT_NEXT_STEP : serverHint;
}
