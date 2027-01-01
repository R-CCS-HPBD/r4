/**
 * The accessibility settings of the console (UI overhaul plan 2026-11-24,
 * lane UX-S7): plain mode, no colour, ASCII glyphs, reduced motion, mouse
 * off. Plan section 1, rule 7: shape plus word, never colour alone.
 *
 * Read once at start from the command line and the environment
 * (`a11y.ts`); shell2 reads the result through `active.ts`.
 */

export interface A11ySettings {
  /** `--plain`, `R4_TUI_PLAIN=1`: the blocks printed linearly, no
   * alternate screen, no spinner (`../plain/`). */
  plain: boolean;
  /** False under `NO_COLOR` (any non-empty value, no-color.org) or
   * `--no-color`: rows carry attributes, never a colour of their own. */
  color: boolean;
  /** The ASCII set (states `* ? + x ! # o`, marks and lines): `--ascii`, `R4_TUI_ASCII=1`, or
   * implied when `color` is false. */
  ascii: boolean;
  /** The static running mark in place of the spinner: `--reduced-motion`,
   * `R4_TUI_REDUCED_MOTION=1`, or implied by `plain`. */
  reducedMotion: boolean;
  /** False: `--no-mouse` or `R4_TUI_MOUSE=off`; the terminal keeps its own
   * selection, and every click has a key anyway (plan section 2.7). */
  mouse: boolean;
}

export const DEFAULT_A11Y: Readonly<A11ySettings> = Object.freeze({
  plain: false,
  color: true,
  ascii: false,
  reducedMotion: false,
  mouse: true,
});

/** The command-line switches. `r4 console` passes the same names on
 * (r4/src/r4/_cli/console.py `A11Y_FLAGS`). */
export const A11Y_FLAGS = Object.freeze({
  plain: "--plain",
  noColor: "--no-color",
  ascii: "--ascii",
  reducedMotion: "--reduced-motion",
  noMouse: "--no-mouse",
});

/** The environment variables. `NO_COLOR` is the cross-tool convention. */
export const A11Y_ENV = Object.freeze({
  plain: "R4_TUI_PLAIN",
  noColor: "NO_COLOR",
  ascii: "R4_TUI_ASCII",
  reducedMotion: "R4_TUI_REDUCED_MOTION",
  mouse: "R4_TUI_MOUSE",
});
