/**
 * Detail-pane chrome title — pure (pinned by tests; 2026-10-06 focus model).
 */

export const PANE_TITLES: Record<string, string> = {
  dashboard: "Overview",
  research: "Research",
  tasks: "Tasks",
  // D2 (core-flows plan): pane id "work" — the unified Work view (local runs
  // + remote jobs + approvals + workflows; slash aliases /work + /workflows).
  work: "Work",
  knowledge: "Knowledge",
  infrastructure: "Infrastructure",
  loop: "Workflow builder (local demo)",
  settings: "Settings",
  sessions: "Sessions",
  codeview: "Code view",
  catalog: "Catalog",
  term: "Terminal",
  // One name with the tray it shows and with every message that points at
  // it (lib/activity-tabs.ts ACTIVITY_LOG_NAME).
  logs: "Activity log",
};

/** Views whose space OWNS Tab for an internal cycle (research focus,
 *  knowledge catalog/verify), and the terminal, whose shell gets Tab: the
 *  global Tab focus-toggle (keymap, last binding) never fires there, so
 *  their key is the pane-focus chord (keymap `pane.focus.key`). */
const CHORD_ONLY_VIEWS = new Set(["research", "knowledge", "term"]);

/** The chord that moves the keys into the open pane and back, in every
 *  view (UX review 2026-12-30, tui-classic-persona-23: "click to focus"
 *  told a keyboard user to use a mouse). */
export const PANE_FOCUS_KEY = "f8";
export const PANE_FOCUS_KEY_LABEL = "F8";

/** The mark a focused pane's title carries: focus is told by words, not by
 *  the title's colour alone (tui-classic-rubric-22). */
export const PANE_FOCUS_MARK = "[keys here]";

export interface PaneTitleOpts {
  /** The pane covers the whole screen (narrow terminals). */
  sheet?: boolean;
  /** Columns the title may take; it drops words, never the mark. */
  width?: number;
}

/** The key that moves focus between the composer and `view`'s pane. */
export function paneFocusKeyLabel(view: string): string {
  return CHORD_ONLY_VIEWS.has(view) ? PANE_FOCUS_KEY_LABEL : "Tab";
}

/** Views that, once focused, use Tab inside (Infrastructure: Endpoints ↔
 *  Jobs; Settings: its panels): Tab moves the keys in, the chord out. */
const TAB_INSIDE_VIEWS = new Set(["infrastructure", "settings"]);

/** The key that returns the keys from `view`'s focused, docked pane. */
export function paneLeaveKeyLabel(view: string): string {
  return CHORD_ONLY_VIEWS.has(view) || TAB_INSIDE_VIEWS.has(view) ? PANE_FOCUS_KEY_LABEL : "Tab";
}

/** How the keys get back to the message box from a focused pane. A sheet
 *  has no chat beside it: Esc closes it (the terminal's shell takes Esc, so
 *  there the chord does). */
function leaveHints(view: string, sheet: boolean): string[] {
  const sheetKey = view === "term" ? PANE_FOCUS_KEY_LABEL : "Esc";
  const key = sheet ? sheetKey : paneLeaveKeyLabel(view);
  return [`${key}: back to chat`, `${key}: chat`, key];
}

function firstFitting(variants: string[], width: number | undefined): string {
  if (width === undefined) return variants[0]!;
  return variants.find((v) => v.length <= width) ?? variants[variants.length - 1]!;
}

export function paneTitle(view: string, paneFocus: boolean, opts: PaneTitleOpts = {}): string {
  const base = PANE_TITLES[view] ?? view;
  if (!paneFocus) {
    const key = paneFocusKeyLabel(view);
    return firstFitting([`${base} · ${key} to focus`, `${base} · ${key}`], opts.width);
  }
  const marked = `${base} ${PANE_FOCUS_MARK}`;
  const hints = leaveHints(view, opts.sheet === true);
  return firstFitting([...hints.map((h) => `${marked} · ${h}`), marked], opts.width);
}

/** Views whose own keys include "/" (the catalog's search) or every key
 *  (the terminal's shell): there "/" is not the way to the command list. */
const SLASH_OWNING_VIEWS = new Set(["term", "catalog"]);

/** Does "/" typed in the focused pane open the command list
 *  (lib/pane-stray-keys.ts)? */
export function paneYieldsSlash(view: string): boolean {
  return !SLASH_OWNING_VIEWS.has(view);
}

/** The row under a full-screen pane: the key that returns to the chat
 *  first, then how to get elsewhere. Fewer words when narrow, never
 *  without the key. (A focused terminal passes F1–F7 to its shell.) */
export function sheetBackRow(view: string, width: number): string {
  if (view === "term") {
    return firstFitting(
      [`Full-screen terminal · ${PANE_FOCUS_KEY_LABEL}: back to chat`, `${PANE_FOCUS_KEY_LABEL}: back to chat`],
      width,
    );
  }
  const back = "Esc: back to chat";
  const panes = "F1–F7: other panes";
  const slash = paneYieldsSlash(view) ? ["/: commands"] : [];
  return firstFitting(
    [
      ["Full-screen pane", back, panes, ...slash].join(" · "),
      [back, panes, ...slash].join(" · "),
      [back, panes].join(" · "),
      back,
    ],
    width,
  );
}

/** The status bar's note while a pane covers the chat. */
export function sheetStatusNote(view: string): string {
  return `${view === "term" ? PANE_FOCUS_KEY_LABEL : "Esc"}: chat`;
}

/** A pane-opening command's line in the command list: the pane by the
 *  name its title shows ("/workflows — Open detail pane → work" named a
 *  thing no screen calls that; UX review 2026-12-30, tui-classic-persona-10). */
export function paneOpenHelp(view: string): string {
  if (view === "work") return "Open the Work pane (jobs, endpoints, workflows)";
  if (view === "loop") return "Open the Workflow builder pane (local demo)";
  return `Open the ${PANE_TITLES[view] ?? view} pane`;
}
