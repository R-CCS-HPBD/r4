/**
 * The key map of shell2 as the help page shows it (plan 2026-11-24
 * section 2.7): the global table, then the keys of what has the focus.
 * Words only, never an internal command id. Pure data.
 *
 * The rows say what the keys do in this preview. A key the plan lists that
 * no lane has wired yet is left out rather than promised (`!` shell
 * execution, `{` `}`, the Thread search).
 */

import { OBJECT_KEY_BINDINGS } from "../objects";
import { ACCESSIBILITY_OPTIONS } from "../settings/discovery";

export interface KeyRow {
  keys: string;
  action: string;
}

export interface KeySection {
  title: string;
  rows: readonly KeyRow[];
}

/** What had the keys when help opened. */
export type HelpFocus = "composer" | "ask" | "tasks" | "sessions" | "page" | "objects";

export const GLOBAL_KEYS: KeySection = {
  title: "Everywhere",
  rows: [
    { keys: "Enter", action: "send; while a turn runs, queue" },
    { keys: "Alt+Enter, Ctrl+J", action: "new line" },
    { keys: "Esc", action: "close a menu, page or drawer; go up one Task level" },
    { keys: "Esc Esc", action: "stop the running turn" },
    { keys: "Up, Down", action: "on an empty composer: take back the last queued message, then history" },
    { keys: "Ctrl+T", action: "Tasks: page, drawer or dock (no longer the Logs pane: /log)" },
    { keys: "Ctrl+K", action: "Sessions: switch, rename, resume" },
    { keys: "Ctrl+G", action: "go to the oldest open Ask (copy is in the . menu)" },
    { keys: "Ctrl+O", action: "detail: open or close every fold" },
    { keys: "Ctrl+P", action: "palette: actions and commands" },
    { keys: "/", action: "commands; an exactly typed command wins over the highlighted one" },
    { keys: "@", action: "mention a file" },
    { keys: "Ctrl+R", action: "history search" },
    { keys: "Ctrl+E", action: "edit the draft in $EDITOR" },
    { keys: "PgUp, PgDn", action: "scroll the Thread; a card's choose stage pages evidence; note/confirm stages scroll the Thread" },
    { keys: "Ctrl+C", action: "clear the input; twice quits" },
    { keys: "?, F1", action: "this page (? on an empty composer)" },
  ],
};

const FOCUS_SECTIONS: Readonly<Record<HelpFocus, KeySection>> = {
  composer: {
    title: "The composer",
    rows: [
      { keys: "Shift+Tab", action: "mode: chat → plan → autopilot" },
      { keys: "Tab", action: "complete a command or file; on an empty composer, focus the last Thread object" },
      { keys: "Enter on an empty line", action: "restart the bridge when it is down" },
    ],
  },
  objects: {
    title: "Thread objects",
    rows: [
      ...OBJECT_KEY_BINDINGS.map((binding) => ({ keys: binding.keys, action: binding.action })),
      { keys: "1…9", action: "in the object menu: run that supported action on this object" },
    ],
  },
  ask: {
    title: "The Ask card (it has the keys)",
    rows: [
      { keys: "1…9", action: "answer with that option" },
      { keys: "Up, Down, Enter", action: "move the selection, answer with it" },
      { keys: "PgUp, PgDn", action: "choose: page the preview and reason, options stay; note/confirm: scroll the Thread" },
      { keys: "y, a, n", action: "an approval: once, always, reject" },
      { keys: "Tab", action: "add a note to the selected option" },
      { keys: "Esc", action: "asks \"reject? enter confirms\"; never rejects by itself" },
    ],
  },
  tasks: {
    title: "Tasks",
    rows: [
      { keys: "Up, Down, PgUp, PgDn", action: "move the focus bar" },
      { keys: "Enter", action: "enter the Task's Thread; on a Needs you row, its card" },
      { keys: "Left, Right", action: "fold or open a subtree" },
      { keys: "1…9", action: "answer the selected row's Ask" },
      { keys: ".", action: "the verb menu of the focused Task" },
      { keys: "typing", action: "filter the list" },
    ],
  },
  sessions: {
    title: "Sessions",
    rows: [
      { keys: "Up, Down, Enter", action: "select, switch to the session" },
      { keys: "Ctrl+R", action: "rename" },
      { keys: "F5", action: "refresh the list" },
      { keys: "typing", action: "filter the list" },
    ],
  },
  page: {
    title: "A page (Library, Compute, run form, Settings, /status, /log)",
    rows: [
      { keys: "Up, Down, PgUp, PgDn", action: "select a row; scroll /status and /log" },
      { keys: "Enter", action: "choose the row; on the run form, run it" },
      { keys: "Tab, Shift+Tab", action: "the run form's next or previous field" },
      { keys: "F5", action: "ask again" },
      { keys: "typing", action: "filter the list" },
      { keys: "Esc", action: "back one page; the last closes" },
    ],
  },
};

const ACCESSIBILITY_KEYS: KeySection = {
  title: "Accessibility",
  rows: ACCESSIBILITY_OPTIONS.map((option) => ({ keys: option.invocation, action: option.action })),
};

export const PAGE_KEYS: KeySection = {
  title: "On this page",
  rows: [
    { keys: "Up, Down, PgUp, PgDn", action: "scroll" },
    { keys: "Esc, ?, F1", action: "close" },
  ],
};

/** The sections in the order the page shows them: what has the focus
 * first, then the global table. */
export function helpSections(focus: HelpFocus): KeySection[] {
  return [FOCUS_SECTIONS[focus], GLOBAL_KEYS, ACCESSIBILITY_KEYS, PAGE_KEYS];
}
