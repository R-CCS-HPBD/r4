/**
 * One word for a running turn, on every surface that shows it (UX review
 * 2026-12-30, tui-classic-rubric-25: the message header said "streaming…"
 * while the status bar said "thinking…" for the same moment).
 *
 * "thinking…" until the reply has text, "writing…" from then on.
 */

export function turnWord(replyHasText: boolean): string {
  return replyHasText ? "writing…" : "thinking…";
}

/** Has the reply now being received any text yet? */
export function streamingReplyHasText(
  messages: readonly { role: string; streaming?: boolean; content: string }[],
): boolean {
  const last = messages[messages.length - 1];
  return Boolean(last && last.role === "assistant" && last.streaming && last.content.trim());
}
