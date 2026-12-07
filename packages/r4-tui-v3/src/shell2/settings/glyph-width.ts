/**
 * The glyph-width check (lane UX-S7, acceptance "PTY glyph-width check").
 * Every mark the shell draws must take exactly one terminal cell: a glyph
 * that a terminal draws two cells wide shifts every column after it, and
 * the row no longer fits the width the renderer laid it out for.
 *
 * Pure. tests/shell2-a11y/glyph-width.test.ts measures with a real
 * terminal emulator (@xterm/headless) and passes its measure in.
 *
 * TASK ux-s7-05 implements both functions; the doc comments are the spec.
 */

import { MARK, R4_LOGO, SPINNER_FRAMES, STATE_GLYPHS, STATE_GLYPHS_ASCII } from "../../../../r4-console-core/src/render/index";
import { MENU_POINTER, MENU_POINTER_ASCII } from "../menu/render";

/**
 * Every glyph the console draws, de-duplicated, first occurrence kept, in
 * this order:
 *   1. `Object.values(STATE_GLYPHS)`,
 *   2. `Object.values(STATE_GLYPHS_ASCII)`,
 *   3. `SPINNER_FRAMES`,
 *   4. `Object.values(MARK)`,
 *   5. `MENU_POINTER` and `MENU_POINTER_ASCII` of `../menu/render`.
 * The first four come from
 * `../../../../r4-console-core/src/render/index` (glyphs.ts).
 */
export function consoleGlyphs(): string[] {
  return [
    ...new Set([
      ...Object.values(STATE_GLYPHS),
      ...Object.values(STATE_GLYPHS_ASCII),
      ...SPINNER_FRAMES,
      ...Object.values(MARK),
      MENU_POINTER,
      MENU_POINTER_ASCII,
    ]),
  ];
}

/**
 * The characters of the R4 logo of the idle welcome (`R4_LOGO`, the core's
 * `render/brand.ts`) other than the blank, each once: `█ ╗ ╔ ═ ╝ ╚ ║`. A
 * terminal that draws them two cells wide (an East Asian ambiguous-width
 * setting) breaks the art; `--ascii` draws `R4_LOGO_ASCII` there
 * (render/README.md). Kept apart from `consoleGlyphs`: the logo is art, not
 * a mark a row is laid out around.
 */
export function logoGlyphs(): string[] {
  return [...new Set([...R4_LOGO.join("")].filter((glyph) => glyph !== " "))];
}

/** Whether the block logo draws right where `widthOf` measures: every
 * logo glyph is one cell. False: the ASCII twin is the one to draw. */
export function blockLogoFits(widthOf: (glyph: string) => number): boolean {
  return wideGlyphs(logoGlyphs(), widthOf).length === 0;
}

/**
 * The glyphs of `glyphs` whose `widthOf(glyph)` is not exactly 1, in the
 * order given, each once. `[]` when every glyph is one cell.
 */
export function wideGlyphs(glyphs: readonly string[], widthOf: (glyph: string) => number): string[] {
  return [...new Set(glyphs)].filter((glyph) => widthOf(glyph) !== 1);
}

/**
 * The glyphs of `glyphs` that are not exactly one printable ASCII
 * character (code 0x21 to 0x7e), in the order given, each once. The ASCII
 * state set must give `[]`.
 */
export function nonAscii(glyphs: readonly string[]): string[] {
  return [...new Set(glyphs)].filter((glyph) => {
    if (glyph.length !== 1) return true;
    const code = glyph.charCodeAt(0);
    return code < 0x21 || code > 0x7e;
  });
}
