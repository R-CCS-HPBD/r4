/**
 * The words that mark the demo adapter's data (UX review 2026-12-30,
 * tui-classic-rubric-07). The offline adapter is also the fallback when the
 * r4 CLI is not found, so its sample endpoints, jobs and agents must never
 * read as the user's platform: no "connected", and a label on every screen
 * that shows them. Pure: shared by the status bar, the pane, the title
 * screen and /health.
 */

import type { ConnectionStatus } from "../types";

/** The connection of the demo adapter: nothing is connected. */
export const DEMO_CONNECTION: ConnectionStatus = { gateway: "demo", umrs: "demo", hpc: "demo" };

/** Status bar chip, reserved like the web chip (never dropped by the fit). */
export const DEMO_CHIP = "DEMO DATA";

/** The one chip that stands in for the three connection edges. */
export const DEMO_NOT_CONNECTED = "not connected";

/** Title screen line under the tagline. */
export const DEMO_SPLASH_LINE = "DEMO: sample data, not your platform. Nothing is sent.";

const PANE_NOTES = [
  "Sample data, not your platform. /health says how to connect.",
  "Sample data, not your platform.",
  "Sample data",
];

/** The pane's first row: the longest wording that fits `width` cells. */
export function demoPaneNote(width: number): string {
  return PANE_NOTES.find((note) => note.length <= width) ?? PANE_NOTES[PANE_NOTES.length - 1]!;
}

/** A demo agent's activity in the status bar ("sample: literature: …"). */
export function sampleActivity(text: string): string {
  return text.startsWith("● ") ? `● sample: ${text.slice(2)}` : `sample: ${text}`;
}

/** Why the demo adapter is active (lib/detect-backend): asked for
 * ("explicit", "forced": --demo, R4_TUI_BACKEND=offline), or the fallback
 * of a console that found no r4 CLI. */
export type DemoReason = "explicit" | "forced" | "r4-unavailable" | "cli-unavailable";

/** True when the user did not ask for the demo: "start without --demo" is
 * no advice to someone who never passed it. */
export function isDemoFallback(reason: DemoReason | undefined): boolean {
  return reason === "r4-unavailable" || reason === "cli-unavailable";
}

const FALLBACK_WHY = "The r4 CLI was not found, so this console shows a demo.";
const FALLBACK_STEP = "install the r4 CLI, sign in (r4 auth login) and start r4 console again";

/** The demo chat's next step, by why the demo is on. */
export function demoChatNextStep(reason: DemoReason | undefined): string {
  if (isDemoFallback(reason)) {
    return `${FALLBACK_WHY} To chat with a model: ${FALLBACK_STEP} (/health shows what is connected).`;
  }
  return "To chat with a model, start r4 console signed in and without --demo (/health shows what is connected).";
}

/** /health lines of the demo adapter. */
export function demoHealthLines(reason: DemoReason | undefined): string[] {
  const sample = "Not connected: the endpoints, jobs and agents shown are sample data.";
  if (isDemoFallback(reason)) return [sample, `${FALLBACK_WHY} For your platform: ${FALLBACK_STEP}.`];
  return [sample, "For your platform: install the r4 CLI, sign in (r4 auth login), then start r4 console without --demo."];
}
