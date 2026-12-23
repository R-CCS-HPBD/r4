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
    { keys: "Esc Esc", action: "stop the running turn; on an idle, empty composer: rewind to an earlier prompt" },
    { keys: "Up, Down", action: "on an empty composer: take back the last queued message, then history" },
    { keys: "Ctrl+T", action: "Tasks: page, drawer or dock (no longer the Logs pane: /log)" },
    { keys: "Ctrl+K", action: "Sessions: switch, rename, resume" },
    { keys: "Ctrl+N", action: "start a new session (/new, /tab new)" },
    { keys: "Ctrl+G", action: "go to the oldest open Ask (copy is in the . menu)" },
    { keys: "Ctrl+O", action: "detail: open or close every fold (a tool's call and its result)" },
    { keys: "Ctrl+P", action: "palette: actions and commands" },
    { keys: "/, Ctrl+/, Ctrl+.", action: "commands; an exactly typed command wins over the highlighted one" },
    { keys: "Alt+W", action: "the newest workflow run's DAG (/workflow graph <id> for another)" },
    { keys: "@", action: "mention a file" },
    { keys: "Ctrl+R", action: "history search" },
    { keys: "Ctrl+E", action: "edit the draft in $EDITOR" },
    { keys: "PgUp, PgDn", action: "scroll the Thread; a card's choose stage pages evidence; note/confirm stages scroll the Thread" },
    { keys: "Ctrl+C", action: "clear the input; during a turn, stop it; twice on an idle, empty composer quits" },
    { keys: "Ctrl+D", action: "on an idle, empty composer: twice quits" },
    { keys: "?, F1", action: "this page (? on an empty composer; /help, /?)" },
  ],
};

/** Lane L4's keys (shell2 parity 2026-12-04): focus, mouse and copy. */
export const FOCUS_KEYS: KeySection = {
  title: "Focus, mouse and copy",
  rows: [
    { keys: "Tab", action: "tab chat, tab tasks, tab pane: move the keys between the chat, Tasks and the open pane" },
    { keys: "Home, End", action: "Thread top/tail (on an empty composer)" },
    { keys: "Ctrl+Y", action: "copy selection" },
    { keys: "Ctrl+Alt+M", action: "mouse on/off (off: the terminal selects and scrolls)" },
    { keys: "wheel", action: "wheel scroll: the Thread, Tasks or the page under the pointer" },
    { keys: "click", action: "on a Thread row: open or close that block's detail" },
    { keys: "click", action: "click focus: the region you click has the keys" },
  ],
};

/** Classic keys and panes, and where each one is now. */
export const WHERE_MOVED: KeySection = {
  title: "Where things moved",
  rows: [
    { keys: "Tab, Esc", action: "between the chat and a pane (the classic pane focus)" },
    { keys: "F2, F3, F6", action: "research loops and workflows are Tasks: Ctrl+T" },
    { keys: "F4, F5, F7", action: "pages: /library, /compute, /settings" },
    { keys: "F9, Logs pane", action: "/log (activity and console notices)" },
    { keys: "F12", action: "? or F1, /help" },
    { keys: "Alt+W", action: "the newest run's DAG; /workflow graph <id>" },
    { keys: "Ctrl+Q", action: "Ctrl+C twice, /quit" },
    { keys: "chat tabs", action: "sessions: Ctrl+K lists them, Ctrl+N starts one" },
  ],
};

export const GETTING_STARTED: KeySection = {
  title: "Getting started",
  rows: [{ keys: "/tour, /tour map", action: "Getting started: a guided tour of the console, and its map" }],
};

/** One catalog command as the help page needs it (`SlashEntryLike`). */
export interface CatalogEntry {
  name: string;
  help: string;
  takesArgs?: boolean;
  aliases?: string[];
  subcommands?: string[];
  argsHint?: string;
  hidden?: boolean;
}

function catalogAction(entry: CatalogEntry, routed?: (name: string) => string | undefined): string {
  const where = routed?.(entry.name);
  if (where !== undefined) return where;
  const aliases = (entry.aliases ?? []).filter((alias) => alias !== "");
  const also = aliases.length > 0 ? ` (also ${aliases.map((alias) => `/${alias}`).join(", ")})` : "";
  const subs = (entry.subcommands ?? []).length > 0 ? ` · ${(entry.subcommands ?? []).join(" ")}` : "";
  return `${entry.help.trim() || "—"}${also}${subs}`;
}

/** Every command of the backend catalog: `/name args`, what it does, its
 * aliases and subcommands (the classic help overlay's catalog). */
export function catalogSection(entries: readonly CatalogEntry[], routed?: (name: string) => string | undefined): KeySection {
  const shown = entries.filter((entry) => entry.hidden !== true);
  const rows = [...shown]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((entry) => ({ keys: `/${entry.name}${entry.argsHint ? ` ${entry.argsHint}` : entry.takesArgs ? " …" : ""}`, action: catalogAction(entry, routed) }));
  return { title: "All commands", rows: rows.length > 0 ? rows : [{ keys: "…", action: "loading the command catalog" }] };
}

const FOCUS_SECTIONS: Readonly<Record<HelpFocus, KeySection>> = {
  composer: {
    title: "The composer",
    rows: [
      { keys: "Shift+Tab", action: "mode: chat → plan → autopilot" },
      { keys: "Tab", action: "complete a command or file; on an empty composer, focus the last Thread object" },
      { keys: "Enter on an empty line", action: "restart the bridge when it is down" },
      { keys: "!cmd", action: "run cmd in your local shell; its output is the next message to the agent" },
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
