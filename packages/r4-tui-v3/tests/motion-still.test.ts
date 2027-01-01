/**
 * Reduced motion: R4_TUI_REDUCED_MOTION / --reduced-motion (and the older
 * R4_TUI_STILL) freeze decorative animation in the classic console too
 * (UX review 2026-12-30, rubric-26: the switch was read and ignored).
 */
import { afterEach, describe, it, expect } from "bun:test";
import { decorativeInterval, decorativeMotion, motionAllowed } from "../src/lib/motion";
import { setConsoleA11y } from "../src/lib/a11y-flags";

afterEach(() => setConsoleA11y({ reducedMotion: false }));

describe("reduced motion", () => {
  it("motionAllowed defaults true; R4_TUI_STILL=1 disables", () => {
    expect(motionAllowed({})).toBe(true);
    expect(motionAllowed({ R4_TUI_STILL: "1" })).toBe(false);
    expect(motionAllowed({ R4_TUI_STILL: "0" })).toBe(true);
  });

  it("R4_TUI_REDUCED_MOTION disables it as well", () => {
    expect(motionAllowed({ R4_TUI_REDUCED_MOTION: "1" })).toBe(false);
    expect(motionAllowed({ R4_TUI_REDUCED_MOTION: "true" })).toBe(false);
    expect(motionAllowed({ R4_TUI_REDUCED_MOTION: "0" })).toBe(true);
  });

  it("the switch set at boot stops decorative timers", () => {
    setConsoleA11y({ reducedMotion: true });
    expect(decorativeMotion()).toBe(false);
    expect(decorativeInterval(() => {}, 10)).toBeUndefined();
    setConsoleA11y({ reducedMotion: false });
    const timer = decorativeInterval(() => {}, 10_000);
    expect(timer).toBeDefined();
    clearInterval(timer);
  });
});
