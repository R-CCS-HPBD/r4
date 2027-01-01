/**
 * The new-session chooser's lines — pure (UX review 2026-12-30,
 * tui-classic-rubric-25).
 *
 * What the review saw at 120x40: "[f] Server (frontend)  (unavailable — the
 * session service did not answe…", "…today only research loops run …" and a
 * footer ending "[c] cluster shows why (". Each row was cut to one line, at
 * a cap two cells wider than the box's inside. Now an option's reason and
 * consequence wrap to the inside of the box, and so does the footer.
 */

import { wrapText } from "./text";
import type { VenuePickerOption } from "./session-filters";

/** The overlay takes 64% of the terminal; its border and padding take two
 *  cells on each side. */
export function venuePickerCols(termCols: number): number {
  return Math.max(20, Math.floor(termCols * 0.64) - 4);
}

/** "▸ [l] " — the cursor's column, the key, a space. */
const HEAD_INDENT = 6;
/** The consequence lines' indent under the label. */
export const VENUE_CONSEQUENCE_INDENT = 4;

/** The footer's keys, from the options as they are now: a letter is said
 *  to choose only while its option can be chosen. With Server unavailable
 *  the footer read "Enter or l/f choose", and "f" chose nothing. */
export function venuePickerFooter(options: readonly VenuePickerOption[]): string {
  const keys = (disabled: boolean) => options.filter((o) => o.disabled === disabled).map((o) => o.key);
  const chosen = ["Enter", ...keys(false)].join("/");
  const refused = keys(true).join("/");
  return ["↑↓ select", `${chosen}: choose`, ...(refused ? [`${refused}: why not`] : []), "Esc cancel"].join(" · ");
}

/** What the box says when the key of an unavailable option is pressed. It
 *  is a line of the box: as a notice it landed in the transcript, under
 *  the chooser, where it could not be read. */
export function venueRefusalLine(option: VenuePickerOption): string {
  return `${option.label} cannot be chosen: ${option.disabledReason}`;
}

export interface VenueOptionLines {
  /** The label and, for a disabled option, its reason: the first line
   *  starts at the key, the rest hang under the label. */
  head: string[];
  /** What choosing it means (shown when the terminal is tall enough). */
  consequence: string[];
}

export function venueOptionLines(option: VenuePickerOption, cols: number): VenueOptionLines {
  const text = option.disabled ? `${option.label} (${option.disabledReason})` : option.label;
  const [first = "", ...rest] = wrapText(text, Math.max(8, cols - HEAD_INDENT), 4);
  const pad = " ".repeat(HEAD_INDENT);
  return {
    head: [`[${option.key}] ${first}`, ...rest.map((line) => `${pad.slice(2)}${line}`)],
    consequence: wrapText(option.consequence, Math.max(8, cols - VENUE_CONSEQUENCE_INDENT), 4),
  };
}

export interface VenuePickerLayout {
  options: VenueOptionLines[];
  footer: string[];
  /** Consequence lines are shown (the terminal is tall enough). */
  full: boolean;
  /** Rows of the whole box, border and padding included. */
  rows: number;
}

/** Border (2) + padding (2) + the key trap's row. */
const CHROME_ROWS = 4;

function boxRows(options: VenueOptionLines[], footer: string[], full: boolean): number {
  const perOption = (o: VenueOptionLines) => o.head.length + (full ? o.consequence.length + 1 : 0);
  return CHROME_ROWS + footer.length + options.reduce((sum, o) => sum + perOption(o), 0);
}

/** Lay the chooser out for a terminal of `termCols` x `termRows`: a short
 *  terminal drops the consequence lines, never an option or the footer.
 *  `refusal` (venueRefusalLine) is shown above the footer's keys. */
export function venuePickerLayout(
  options: readonly VenuePickerOption[],
  termCols: number,
  termRows: number,
  refusal = "",
): VenuePickerLayout {
  const cols = venuePickerCols(termCols);
  const lines = options.map((option) => venueOptionLines(option, cols));
  const footer = [...(refusal ? wrapText(refusal, cols, 3) : []), ...wrapText(venuePickerFooter(options), cols, 3)];
  const full = boxRows(lines, footer, true) <= termRows - 2;
  return { options: lines, footer, full, rows: Math.min(boxRows(lines, footer, full), Math.max(1, termRows)) };
}
