/** Existing accessibility invocations, shared by `?` help and `/settings`. */
export interface AccessibilityOption {
  id: string;
  title: string;
  invocation: string;
  action: string;
}

export const ACCESSIBILITY_OPTIONS: readonly AccessibilityOption[] = [
  { id: "plain", title: "Plain", invocation: "r4 console --plain", action: "plain lines for screen readers and pipes" },
  {
    id: "no-color",
    title: "No colour",
    invocation: "NO_COLOR=1 r4 console --shell next",
    action: "no colour and ASCII state glyphs in shell2",
  },
  {
    id: "reduced-motion",
    title: "Reduced motion",
    invocation: "r4 console --shell next --reduced-motion",
    action: "a static running mark in shell2",
  },
  {
    id: "high-contrast",
    title: "High contrast",
    invocation: "/theme high-contrast",
    action: "apply the existing high-contrast theme",
  },
];
