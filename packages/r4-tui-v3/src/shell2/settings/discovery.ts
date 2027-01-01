/** Existing accessibility invocations, shared by `?` help and `/settings`.
 *
 * 2026-12-24 (next-shell parity wave, audit row IC-18): each option names the
 * setting of `A11ySettings` it turns on (`setting`), so the Settings page can
 * say whether it is on in this process; ASCII and the mouse switch are
 * listed (they were switches with no row). `invocation` is how a new console
 * is started with it: these are read once at start (`a11y.ts`). */
import type { A11ySettings } from "./types";

export interface AccessibilityOption {
  id: string;
  title: string;
  invocation: string;
  action: string;
  /** The setting this option turns on; absent: it is not a launch setting
   * (the high-contrast theme is a `/theme`). */
  setting?: keyof A11ySettings;
  /** True when the option is on while the setting is false (`mouse`). */
  inverted?: boolean;
}

export const ACCESSIBILITY_OPTIONS: readonly AccessibilityOption[] = [
  { id: "plain", title: "Plain", invocation: "r4 console --plain", action: "plain lines for screen readers and pipes", setting: "plain" },
  {
    id: "no-color",
    title: "No colour",
    invocation: "NO_COLOR=1 r4 console --shell next",
    action: "no colour, and ASCII marks for running, done and failed",
    setting: "color",
    inverted: true,
  },
  { id: "ascii", title: "ASCII glyphs", invocation: "r4 console --shell next --ascii", action: "ASCII marks in place of symbols", setting: "ascii" },
  {
    id: "reduced-motion",
    title: "Reduced motion",
    invocation: "r4 console --shell next --reduced-motion",
    action: "the running mark does not move",
    setting: "reducedMotion",
  },
  {
    id: "no-mouse",
    title: "Start without the mouse",
    invocation: "r4 console --shell next --no-mouse",
    action: "the terminal keeps its own text selection (Ctrl+Alt+M switches while it runs)",
    setting: "mouse",
    inverted: true,
  },
  {
    id: "high-contrast",
    title: "High contrast",
    invocation: "/theme high-contrast",
    action: "apply the existing high-contrast theme",
  },
];

/** Is a launch option on in `settings`? undefined for one that is not a
 * launch setting. */
export function optionOn(option: AccessibilityOption, settings: Readonly<A11ySettings>): boolean | undefined {
  if (option.setting === undefined) return undefined;
  return settings[option.setting] !== (option.inverted === true);
}
