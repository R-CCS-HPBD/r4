/**
 * Splash branding for the v3 launch frame (W2).
 * Pure content so tests can assert structure without rendering.
 */

import { R4_LOGO as CORE_R4_LOGO } from "../../../r4-console-core/src/render/brand";
import { DEMO_SPLASH_LINE } from "./demo-label";
import { FIRST_STEPS, firstSteps } from "./first-steps";

/** R4 block-letter logo (6 rows × 16 cols). One copy for both shells
 * (2026-12-04): the core's `render/brand.ts`, which shell2's idle welcome
 * draws too; a mutable copy keeps this module's type. */
export const R4_LOGO: string[] = [...CORE_R4_LOGO];

export const SPLASH_TAGLINE = "Research Companion Console";
/** First steps in plain words (lib/first-steps: one list for every
 * first-run surface). */
export const SPLASH_HINTS = FIRST_STEPS;

/**
 * Legacy R4 companion wave art (from companion-tui-js welcome panel).
 * Kept alongside the block logo — adds, never replaces.
 */
export const LEGACY_WAVE_LOGO = [
  "               ██████████████",
  "                      ███████████",
  "         ████████████  ████████████",
  "        █████         ██████████████",
  "       ████    ██████████████████████",
  "      █████  █   █████████████████████",
  "     ██████  ███   ████████████████████",
  "     ██████  █████   ██████████████████",
  "    ███████  ███████   █████████████████",
  "    ███████  ███████████████████████████",
  "     ██████  ██████████████████████████",
  "      █████  ██████████████████████████",
  "      █████  █████████████████████████",
  "       ████  ████████████████████████",
  "         ██  ███████████████████████",
  "          █  █████████████████████",
  "             ███████████████████",
  "                ████████████",
];

/** Cells of indent before each hint row. */
const HINT_INDENT = 2;

/** `demo`: the offline adapter is active; the title says so under the
 * tagline (it was identical to the live title, tui-classic-rubric-07) and
 * the hints name what works on sample data. `width`: cells of the title
 * column; the hints take the wording that fits (rubric-14). */
export function splashLines(version: string, demo = false, width = Number.POSITIVE_INFINITY): string[] {
  return [
    ...R4_LOGO,
    "",
    `${SPLASH_TAGLINE} — v${version}`,
    ...(demo ? [DEMO_SPLASH_LINE] : []),
    "",
    ...firstSteps(demo, width - HINT_INDENT).map((hint) => `${" ".repeat(HINT_INDENT)}${hint}`),
  ];
}

/** Splash body with the legacy wave art appended under the hint block. */
export function splashLinesWithLegacy(version: string, demo = false, width = Number.POSITIVE_INFINITY): string[] {
  return [...splashLines(version, demo, width), "", ...LEGACY_WAVE_LOGO];
}
