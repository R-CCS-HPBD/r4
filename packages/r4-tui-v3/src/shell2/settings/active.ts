/**
 * The settings this process runs with (lane UX-S7). `startShell2` sets
 * them once, before the first frame; the thread styles and the screen read
 * them at paint time. A test that never sets them gets `DEFAULT_A11Y`, so
 * every golden written before this lane holds.
 *
 * One process-wide value on purpose: `NO_COLOR` and the terminal's mouse
 * are properties of the process, and a module value keeps the hook-in into
 * the other lanes' files to one read each.
 */

import { type GlyphOptions, asciiText, stateGlyph } from "../../../../r4-console-core/src/render/index";
import { type A11ySettings, DEFAULT_A11Y } from "./types";

let active: Readonly<A11ySettings> = DEFAULT_A11Y;

export function activeA11y(): Readonly<A11ySettings> {
  return active;
}

/** Set the settings; `undefined` restores the defaults (tests). */
export function setActiveA11y(settings?: A11ySettings): void {
  active = Object.freeze({ ...(settings ?? DEFAULT_A11Y) });
}

/** The glyph options of the core renderer for these settings: only the
 * fields that are on, so a default render passes nothing new. */
export function glyphOptionsOf(settings: Readonly<A11ySettings>): GlyphOptions {
  return {
    ...(settings.ascii ? { ascii: true } : {}),
    ...(settings.reducedMotion ? { reducedMotion: true } : {}),
  };
}

/** `glyphOptionsOf(activeA11y())`. */
export function activeGlyphOptions(): GlyphOptions {
  return glyphOptionsOf(active);
}

/** The console's own words in the set in use: every mark of them in ASCII
 * when that is on (2026-12-25). Never for text somebody wrote. */
export function shownText(text: string): string {
  return active.ascii ? asciiText(text) : text;
}

/** The failed mark (`✗`, `x` in the ASCII set) for these settings: the
 * text rows of the pages and the command output that the core renderer
 * does not draw (wave-4 join, 2026-11-27). */
export function failedMark(): string {
  return stateGlyph("failed", activeGlyphOptions());
}
