/**
 * Where a new chat can run, in the researcher's words (review 2026-12-30).
 * Pure: no `vscode` import.
 *
 * The options come from the console's `venuePickerOptions`
 * (packages/r4-tui-v3/src/lib/session-filters.ts), whose texts are written
 * for the console and name internal plans. Here only the places that work
 * are offered, each with its own label; a place that does not work is not
 * listed, and when only this computer is left nothing is asked.
 */

import type { VenuePickerOption } from "../../../packages/r4-tui-v3/src/lib/session-filters";
import type { VenueChoice } from "../../../packages/r4-tui-v3/src/types";

export const VENUE_PICK_TITLE = "Where should this chat run?";

export interface VenueRow {
  label: string;
  detail: string;
  choice: VenueChoice;
}

const VENUE_LABELS: Record<string, { label: string; detail: string }> = {
  local: { label: "This computer", detail: "Stops when VS Code or r4 closes; can be continued only here." },
  frontend: { label: "R4 server", detail: "Keeps running after you disconnect; can be opened again after signing in." },
};

/** The places a new chat can run now: the options that are not disabled and that have words here. */
export function usableVenues(options: VenuePickerOption[]): VenuePickerOption[] {
  return options.filter((option) => !option.disabled && VENUE_LABELS[option.choice] !== undefined);
}

export function venueRows(options: VenuePickerOption[]): VenueRow[] {
  return usableVenues(options).map((option) => ({ ...VENUE_LABELS[option.choice], choice: option.choice }));
}

const REASON_WORDS: [RegExp, string][] = [
  [/sign|log(ged)? ?in|auth|token|credential|401/i, "you are not signed in to an R4 server"],
  [/gateway|source|not configured/i, "no R4 server is set up for chats"],
];

/** Why the server cannot take a chat, without the bridge's internal terms. */
function plainReason(reason: string): string {
  for (const [pattern, words] of REASON_WORDS) {
    if (pattern.test(reason)) return words;
  }
  return "the R4 server did not answer";
}

/** Said once to someone who has run chats on the server, when a new one starts here instead. */
export function serverUnavailableNotice(reason: string): string {
  return `This chat runs on this computer: chats on the R4 server are unavailable right now (${plainReason(reason)}).`;
}
