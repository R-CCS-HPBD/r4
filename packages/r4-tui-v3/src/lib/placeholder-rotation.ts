/**
 * The message box's idle placeholder.
 *
 * It used to rotate every six seconds through five tips ("Ask about your
 * project…", "/loop start <goal>…"): text that changes on its own under
 * the caret while nothing happened (UX review 2026-12-30, rubric-28). It
 * is one stable line now; the tips live in the help overlay (F12).
 */

export const IDLE_PLACEHOLDER = "Message R4…  (↑/↓ history, @ file, ! shell)";

/** The idle placeholder: the same at every moment. */
export function idlePlaceholder(idleBase?: string): string {
  return idleBase ?? IDLE_PLACEHOLDER;
}
