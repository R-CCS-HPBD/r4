/**
 * The link from a job to its run: `/media?execution=<run id>`.
 *
 * Read from the address when the page opens, so the link works however the
 * page was reached (a click in the console, a reload, a pasted address).
 */

export const RUN_PARAM = "execution";

/** Where the outputs and logs of a run are, as a route of this console. */
export function runOutputsPath(runId: string): string {
  return `/media?${RUN_PARAM}=${encodeURIComponent(runId)}`;
}

/** The run the address asks for, or "" when it names none. */
export function runIdFromAddress(
  search: string = typeof location === "undefined" ? "" : location.search,
): string {
  return new URLSearchParams(search).get(RUN_PARAM)?.trim() ?? "";
}
