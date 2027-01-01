/**
 * What the user gets back when they stop a turn with messages queued
 * behind it (UX review 2026-12-30, rubric-22, decision D3): the messages
 * are not sent; they return to the composer, above a draft that was being
 * typed, and one line says so. A `!command`'s result that waited with
 * them is not sent either, and the same line names its command. Pure.
 */

/** The toast while the stop is on its way; it goes when the turn ends. */
export const STOPPING = "stopping the turn";

const JOIN = "\n\n";

/** The composer's draft with the returned messages first; null when none
 * returned (the draft is left as it is). */
export function returnedDraft(returned: readonly string[], draft: string): string | null {
  if (returned.length === 0) return null;
  const back = returned.map((one) => one.trim()).join(JOIN);
  return draft.trim() === "" ? back : `${back}${JOIN}${draft}`;
}

/** What the footer says of it. */
export function returnedToast(count: number, draft: string): string {
  const what = count === 1 ? "your queued message is" : `your ${count} queued messages are`;
  return `stopped · ${what} back in the composer${draft.trim() === "" ? "" : ", above your draft"}`;
}

/** `the result of !ls was not sent`; "" when no result waited. `commands`
 * are the lines the user typed (`!ls`). */
export function resultsUnsent(commands: readonly string[]): string {
  if (commands.length === 0) return "";
  if (commands.length > 1) return `the results of ${commands.length} !commands were not sent`;
  return `the result of ${(commands[0] ?? "").split("\n")[0]} was not sent`;
}

/** The one line of a stop that left something unsent; null when nothing
 * waited (the `stopping the turn` toast just goes). */
export function stoppedToast(count: number, draft: string, commands: readonly string[] = []): string | null {
  const results = resultsUnsent(commands);
  if (count === 0) return results === "" ? null : `stopped · ${results}`;
  return [returnedToast(count, draft), ...(results === "" ? [] : [results])].join(" · ");
}
