/**
 * Tokens mapping (lane UX-W1): the core's style names and states → CSS
 * classes, and each class → a `--r4-*` custom property of
 * `packages/r4-design/tokens.css`. A row never depends on colour (every
 * state has a glyph and a word); the class only adds colour and weight.
 *
 * Implemented in the design commit: every component uses it, so no worker
 * task depends on another for it. `src/styles/console.css` defines every
 * class named here (tests/tokens.test.ts holds the two together).
 */

import type { Region, StateKey, Style, Tone } from "./core";

/** Every style name a core span may carry. */
export const STYLES: readonly Style[] = [
  "bold",
  "dim",
  "italic",
  "code",
  "link",
  "heading",
  "user",
  "border",
  "running",
  "needsYou",
  "done",
  "failed",
  "blocked",
  "stopped",
  "waiting",
];

export const REGIONS: readonly Region[] = ["header", "thread", "live", "dock", "composer", "footer"];

/** Style → class: `r4-s-<style>`. */
export const STYLE_CLASS: Readonly<Record<Style, string>> = Object.fromEntries(
  STYLES.map((style) => [style, `r4-s-${style}`]),
) as Record<Style, string>;

/** The class of a span's style; "" for a span without one or with a name
 * this table does not know (a newer core). */
export function styleClass(style: string | undefined): string {
  if (style === undefined || !Object.hasOwn(STYLE_CLASS, style)) return "";
  return STYLE_CLASS[style as Style];
}

/** Region → class: `r4-region-<region>`; unknown → `r4-region-thread`. */
export function regionClass(region: string): string {
  return (REGIONS as readonly string[]).includes(region) ? `r4-region-${region}` : "r4-region-thread";
}

/** The colour token of each state (the TUI theme maps the same names). */
export const STATE_COLOR: Readonly<Record<StateKey, string>> = {
  running: "--r4-accent-secondary",
  needsYou: "--r4-warning",
  done: "--r4-success",
  failed: "--r4-error",
  blocked: "--r4-error",
  stopped: "--r4-text-muted",
  waiting: "--r4-text-secondary",
};

/** The task tree's tones on the same tokens. */
export const TONE_COLOR: Readonly<Record<Tone, string>> = {
  running: STATE_COLOR.running,
  needs: STATE_COLOR.needsYou,
  done: STATE_COLOR.done,
  partial: STATE_COLOR.blocked,
  failed: STATE_COLOR.failed,
  stopped: STATE_COLOR.stopped,
  waiting: STATE_COLOR.waiting,
};

/** Tone → class: `r4-tone-<tone>`. */
export function toneClass(tone: Tone): string {
  return `r4-tone-${tone}`;
}

/** Every class a component of this package puts in the DOM besides the
 * style, region and tone classes above. `console.css` has a rule for each. */
export const COMPONENT_CLASSES: readonly string[] = [
  "r4-rows",
  "r4-row",
  "r4-expandable",
  "r4-focused",
  "r4-selected",
  "r4-ask",
  "r4-ask-kind",
  "r4-ask-title",
  "r4-ask-preview",
  "r4-ask-reason",
  "r4-ask-options",
  "r4-ask-option",
  "r4-ask-actions",
  "r4-ask-action",
  "r4-ask-send",
  "r4-ask-note",
  "r4-ask-note-input",
  "r4-ask-confirm",
  "r4-ask-keys",
  "r4-ask-hint",
  "r4-composer",
  "r4-composer-input",
  "r4-composer-row",
  "r4-composer-send",
  "r4-composer-hint",
  "r4-composer-status",
  "r4-queued",
  "r4-queued-block",
  "r4-queued-title",
  "r4-queued-text",
  "r4-queued-action",
  "r4-sessions",
  "r4-session-group",
  "r4-session",
  "r4-current",
  "r4-session-title",
  "r4-session-counts",
  "r4-session-question",
  "r4-tasks",
  "r4-tasks-filter",
  "r4-tasks-filter-text",
  "r4-tasks-filter-hint",
  "r4-tasks-clear",
  "r4-task-section",
  "r4-task-row",
  "r4-needs",
  "r4-task-empty",
];

/** Every custom property the package's CSS may read. Each is defined in
 * `packages/r4-design/tokens.css`; no VS Code theme variable is read here
 * (VS Code maps its theme onto these in the host, lane UX-W5). */
export const TOKEN_VARS: readonly string[] = [
  "--r4-accent",
  "--r4-accent-secondary",
  "--r4-success",
  "--r4-warning",
  "--r4-error",
  "--r4-info",
  "--r4-surface-base",
  "--r4-surface-raised",
  "--r4-surface-overlay",
  "--r4-surface-border",
  "--r4-text-primary",
  "--r4-text-secondary",
  "--r4-text-muted",
  "--r4-text-on-accent",
  "--r4-space-xs",
  "--r4-space-sm",
  "--r4-space-md",
  "--r4-space-lg",
  "--r4-radius-sm",
  "--r4-radius-md",
  "--r4-font-sans",
  "--r4-font-mono",
  "--r4-duration-fast",
  "--r4-ease-standard",
];
