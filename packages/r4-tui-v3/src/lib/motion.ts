/**
 * Reduced-motion switch. `--reduced-motion`, `R4_TUI_REDUCED_MOTION=1` and
 * the older `R4_TUI_STILL=1` freeze decorative animation: spinners show one
 * static mark, the title logo, the mascot and the tab title stop moving.
 * State-transition motion (job progress, graph deltas) is data, not
 * decoration, and stays.
 *
 * The answer is fixed at boot (lib/a11y-flags: the CLI sets it before the
 * first render; an env read per render would flip mid-frame).
 */

import { a11yFromEnv, reducedMotion } from "./a11y-flags";

/** Does this environment allow decorative animation? (Pure; the running
 * console asks decorativeMotion().) */
export function motionAllowed(env: Record<string, string | undefined> = process.env): boolean {
  return !a11yFromEnv(env).reducedMotion;
}

/** True when decorative animation should run. */
export function decorativeMotion(): boolean {
  return !reducedMotion();
}

/** `setInterval` for an animation that is decoration only: no timer at all
 * under reduced motion (the first frame stays). `clearInterval` takes the
 * result either way. */
export function decorativeInterval(tick: () => void, ms: number): ReturnType<typeof setInterval> | undefined {
  if (!decorativeMotion()) return undefined;
  return setInterval(tick, ms);
}
