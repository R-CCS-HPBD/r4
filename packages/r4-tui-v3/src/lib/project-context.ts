/**
 * The project-context preamble sendChatMessage puts before the wire text
 * ("[Project context] Active project: … \n\n<what the user typed>"). Code
 * that reads a wire text as the user's words cuts it first: the demo reply
 * matched the preamble's own words ("files", "project", "plan") and quoted
 * it back as the user's request (UX review 2026-12-30, tui-classic-rubric-07).
 */

export const PROJECT_CONTEXT_PREFIX = "[Project context] ";

/** The user's own text of a wire message. */
export function withoutProjectContext(text: string): string {
  if (!text.startsWith(PROJECT_CONTEXT_PREFIX)) return text;
  const cut = text.indexOf("\n\n");
  return cut < 0 ? text : text.slice(cut + 2);
}
