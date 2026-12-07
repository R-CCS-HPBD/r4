/**
 * Splash branding for the v3 launch frame (W2).
 * Pure content so tests can assert structure without rendering.
 */

import { R4_LOGO as CORE_R4_LOGO } from "../../../r4-console-core/src/render/brand";

/** R4 block-letter logo (6 rows × 16 cols). One copy for both shells
 * (2026-12-04): the core's `render/brand.ts`, which shell2's idle welcome
 * draws too; a mutable copy keeps this module's type. */
export const R4_LOGO: string[] = [...CORE_R4_LOGO];

export const SPLASH_TAGLINE = "Research Companion Console";
export const SPLASH_HINTS = [
  "chat is the primary surface — type to start",
  "Esc opens/closes panes · pane verbs per view · card verbs in transcripts",
  "/skills · /mcp · /workflow — selectable overlays · /code coding mode",
  "Ctrl+P command palette — this list IS the help",
];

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

export function splashLines(version: string): string[] {
  return [
    ...R4_LOGO,
    "",
    `${SPLASH_TAGLINE} — v${version}`,
    "",
    ...SPLASH_HINTS.map((hint) => `  ${hint}`),
  ];
}

/** Splash body with the legacy wave art appended under the hint block. */
export function splashLinesWithLegacy(version: string): string[] {
  return [...splashLines(version), "", ...LEGACY_WAVE_LOGO];
}
