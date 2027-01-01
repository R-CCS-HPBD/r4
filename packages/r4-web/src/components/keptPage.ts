/**
 * What happens to the page when the console learns who is signed in, after a
 * time it did not show that person (Retry found the server, or they signed in
 * again after the session ended).
 */

export interface Before {
  status: string;
  /** The last person shown as signed in. */
  person: string | undefined;
  /** The session had ended, so the page was kept out of sight. */
  ended: boolean;
}

/**
 * "redraw": the page starts again, so its refused requests are asked again.
 * "kept": the page comes back from under "Your session has ended" as it was,
 * with what was typed on it. "same": the page was in view and stays.
 * A page is never kept for another person.
 */
export type PageStep = "redraw" | "kept" | "same";

export function pageStep(was: Before, person: string | undefined, typed: boolean): PageStep {
  if (was.person !== undefined && was.person !== person) return "redraw";
  if (was.status === "authenticated") return "same";
  if (!typed) return "redraw";
  return was.ended ? "kept" : "same";
}
