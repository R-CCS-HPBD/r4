/**
 * The key map of shell2 as the help page shows it (plan 2026-11-24
 * section 2.7): the keys of what has the focus, the global table, then the
 * keys of every other place. Words only, never an internal command id.
 * Pure data.
 *
 * UX review 2026-12-30 (rubric-20): the rows are in a researcher's words
 * (`the conversation`, `the local agent`, `the graph of your newest run`),
 * and nothing here says what the previous console did: every such note is
 * in `WHERE_MOVED`, the page's last section. Every place's keys are on the
 * page from every screen (the card's keys were there only with a card up).
 *
 * The rows say what the keys do. A key the plan lists that no lane has
 * wired yet is left out rather than promised (`{` `}`, the Thread search).
 * 2026-12-24 (chat audit section C item 8): this comment listed `!` shell
 * execution as not wired while the composer section below described it;
 * `!cmd` has run since plan C10.
 */

import { OBJECT_KEY_BINDINGS } from "../objects";
import { ACCESSIBILITY_OPTIONS } from "../settings/discovery";
import { AGENT_STOPPED, OFFLINE, OFFLINE_NEXT } from "../state/status-words";

export interface KeyRow {
  keys: string;
  action: string;
}

export interface KeySection {
  title: string;
  rows: readonly KeyRow[];
}

/** What had the keys when help opened. */
export type HelpFocus = "composer" | "ask" | "tasks" | "sessions" | "page" | "objects" | "viewer";

export const GLOBAL_KEYS: KeySection = {
  title: "Everywhere",
  rows: [
    { keys: "Enter", action: "send; while a turn runs, queue" },
    { keys: "Alt+Enter, Ctrl+J", action: "new line" },
    { keys: "Ctrl+Enter", action: "with messages queued: stop the turn and send them now (where the terminal reports the key); else a new line" },
    { keys: "Ctrl+B", action: "while a turn runs: go on, and be told when it ends" },
    { keys: "Ctrl+S", action: "park the draft; on an empty line, bring the last parked draft back" },
    { keys: "Esc", action: "close a menu, page or drawer; leave a task's conversation; else clear the draft (Up brings it back)" },
    { keys: "Esc Esc", action: "stop the running turn (queued messages come back to the composer); on an idle, empty composer: rewind to an earlier prompt" },
    { keys: "Up, Down", action: "on an empty composer: take back the last queued message, then earlier messages" },
    { keys: "Ctrl+T", action: "Tasks: what is running, what needs you, what is done" },
    { keys: "Ctrl+K", action: "Sessions: switch, rename, resume" },
    { keys: "Ctrl+N", action: "start a new session (/new, /tab new)" },
    { keys: "Ctrl+G", action: "go to the oldest question or approval that waits for you" },
    { keys: "Ctrl+O", action: "detail: open or close every fold (a tool's call and its result)" },
    { keys: "Ctrl+P", action: "palette: actions and commands" },
    { keys: "/, Ctrl+/, Ctrl+.", action: "commands; an exactly typed command wins over the highlighted one" },
    { keys: "Alt+W", action: "the graph of your newest run (/workflow graph <id> for another)" },
    { keys: "@", action: "mention a file" },
    { keys: "Ctrl+R", action: "history search" },
    { keys: "Ctrl+E", action: "edit the draft in $EDITOR" },
    { keys: "PgUp, PgDn", action: "scroll the conversation; on a question card: page through what is being approved" },
    { keys: "Ctrl+C", action: "stop a running !command first; else clear the input; during a turn, stop it; twice on an idle, empty composer quits" },
    { keys: "Ctrl+D", action: "on an idle, empty composer: twice quits" },
    { keys: "?, F1", action: "this page (? on an empty composer; /help, /?)" },
  ],
};

/** Lane L4's keys (shell2 parity 2026-12-04): focus, mouse and copy. */
export const FOCUS_KEYS: KeySection = {
  title: "Focus, mouse and copy",
  rows: [
    { keys: "Tab", action: "tab chat, tab tasks, tab pane: move the keys between the chat, Tasks and the open pane" },
    { keys: "Home, End", action: "the start and the end of the conversation (on an empty composer)" },
    { keys: "Ctrl+Y", action: "copy selection" },
    { keys: "Ctrl+Alt+M", action: "mouse on/off (off: the terminal selects and scrolls)" },
    { keys: "wheel", action: "wheel scroll: the conversation, Tasks or the page under the pointer" },
    { keys: "click", action: "on a row of the conversation: open or close its detail" },
    { keys: "click", action: "click focus: the region you click has the keys" },
  ],
};

/** The keys and panes of the previous console, and where each one is now.
 * The page's last section, and the only one that names what is gone. */
export const WHERE_MOVED: KeySection = {
  title: "Changes from the previous console",
  rows: [
    { keys: "Ctrl+T", action: "was the Logs pane: the log is /log now" },
    { keys: "Ctrl+G", action: "was a cursor on the messages: Tab on an empty composer, then . to copy or act on one" },
    { keys: "Tab, Esc", action: "between the chat and a pane (the classic pane focus)" },
    { keys: "F2, F3, F6", action: "removed: /research is the research page; loops and workflow runs are Tasks: Ctrl+T" },
    { keys: "F4, F5, F7", action: "pages: /library (skills, MCP servers), /workflows (workflows), /compute, /settings" },
    { keys: "F9, Logs pane", action: "/log (activity and console notices)" },
    { keys: "F12", action: "? or F1, /help" },
    { keys: "F1 (dashboard)", action: "/status; F1 is help now" },
    { keys: "status bar", action: "the footer shows only what is off (see \"The footer's exceptions\"); /status has the rest" },
    { keys: "Ctrl+PgUp, Ctrl+PgDn", action: "the activity tabs are gone: Ctrl+T for Tasks, /log for the log" },
    { keys: "Alt+W", action: "the graph of the newest run; /workflow graph <id>" },
    { keys: "Ctrl+Q", action: "Ctrl+C twice, /quit" },
    { keys: "chat tabs", action: "sessions: Ctrl+K lists them, Ctrl+N starts one" },
  ],
};

/**
 * Every word the footer may show at its right, most severe first (the
 * order of `r4-console-core/src/render/chrome.ts` `EXCEPTION_ORDER`), and
 * what to do about it (2026-12-24, lane chrome: "every new exception names
 * the way to act on it"). A narrow footer shows the first and `+N`.
 */
export const FOOTER_EXCEPTIONS: KeySection = {
  title: "The footer's exceptions",
  rows: [
    { keys: AGENT_STOPPED, action: "the local agent process ended: Enter on an empty line starts it again" },
    { keys: OFFLINE, action: `started with no backend: nothing can be sent; ${OFFLINE_NEXT}` },
    { keys: "gateway unreachable", action: "the server does not answer: /status shows the checks; work already sent goes on" },
    { keys: "umrs down, hpc down", action: "the gateway reports the service down: /status; jobs cannot be submitted until it is back" },
    { keys: "signed out", action: "sign in with /connect; /login lists the steps" },
    { keys: "venue paused, venue failed", action: "the remote runtime: /venue status, /venue resume" },
    { keys: "lease 4m", action: "the remote runtime's lease ends in under 5 minutes: /venue status; /venue resume starts it again later" },
    { keys: "sandbox unavailable", action: "this system has no sandbox for shell tools: /sandbox says why" },
    { keys: "sandbox off", action: "shell tools run with your permissions: /sandbox on" },
    { keys: "web: no search backend", action: "public web access, but nothing answers web_search: /search-server up" },
    { keys: "web: not chosen", action: "/web: choose none, allowlist or public before the next message" },
    { keys: "armed: team …", action: "the next message is that team-up's goal: /teamup off to take it back" },
    { keys: "no asking, tools run without asking", action: "autopilot is on: shift+tab or /mode chat goes back to asking" },
    { keys: "workflow arm on", action: "compute runs only as jobs that keep running on the cluster (never on this machine): /workflow off lifts it" },
    { keys: "limited detail (remote)", action: "a remote turn: the worker reports less; /log has what it sent" },
    { keys: "wt:name", action: "files are written in that git worktree: /worktree exit leaves it" },
    { keys: "coding", action: "coding mode is on: /code off" },
    { keys: "/log: 3 notices", action: "warnings or errors you have not looked at: type /log to read them" },
    { keys: "+2", action: "that many more: /status lists them all" },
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
      { keys: "Shift+Tab", action: "mode: chat → plan → autopilot (/mode lists what each does)" },
      { keys: "Tab", action: "complete a command or file; on an empty composer, go to the last item in the conversation" },
      { keys: "Ctrl+Up", action: "go to the last item in the conversation, with or without a draft" },
      { keys: "Enter on an empty line", action: "start the local agent again when it has stopped" },
      { keys: "!cmd", action: "run cmd in your local shell; its output is the next message to the agent" },
    ],
  },
  objects: {
    title: "An item in the conversation (a message, a tool call, a result)",
    rows: [
      ...OBJECT_KEY_BINDINGS.map((binding) => ({ keys: binding.keys, action: binding.action })),
      { keys: "1…9", action: "in the list of actions: run that one" },
    ],
  },
  ask: {
    title: "A question or approval card",
    rows: [
      { keys: "1…9", action: "answer with that option" },
      { keys: "Up, Down, Enter", action: "move the selection, answer with it" },
      { keys: "PgUp, PgDn", action: "page through what is being approved (the command, the diff, the plan); the options stay" },
      { keys: "Tab", action: "add a note to the selected answer; the note line names that answer" },
      { keys: "Esc", action: "asks \"reject? enter confirms\" (a plan: revise, a question: dismiss); never answers by itself" },
      { keys: "Ctrl+C", action: "stop the turn: Esc Esc belongs to the card here, so the live line says ^C stop" },
      { keys: "letters", action: "answer nothing: a line names the keys that do; keys typed as a card appears go to the composer" },
      { keys: "Ctrl+G", action: "leave the card for the composer (or the next card); again to come back" },
      { keys: "always, autopilot", action: "asked once more: Enter confirms, Esc goes back" },
    ],
  },
  tasks: {
    title: "Tasks",
    rows: [
      { keys: "Up, Down, PgUp, PgDn", action: "move the selection" },
      { keys: "Enter", action: "open it: a run's graph, a job's log, a team-up, a loop or a plan run; a sub-agent's conversation; on a Needs you row, its card" },
      { keys: "Left, Right", action: "fold or open a subtree" },
      { keys: "1…9", action: "answer the selected row's question; always opens its card on \"always…? enter confirms\"" },
      { keys: ".", action: "what you can do with the selected task (stop, logs, traces, …), with a filter typed too" },
      { keys: "typing", action: "filter the list" },
      { keys: "all:", action: "typed in the filter: team-ups, loops and plan runs of every project too (runs and jobs are listed for this project only)" },
    ],
  },
  // 2026-12-24: a viewer's keys had no section; the page showed the Tasks keys.
  viewer: {
    title: "A viewer (file, diff, graph, log, job, report)",
    rows: [
      { keys: "Up, Down, PgUp, PgDn, Home, End", action: "scroll; End follows a log" },
      { keys: "Enter", action: "from 100 columns: the whole page, and back beside the chat" },
      { keys: "Up, Down, Enter, Left, Right", action: "a sub-agent's events, the side questions (/btw): move between rows; Enter or Right opens one, Enter or Left folds it" },
      { keys: ".", action: "what you can do with what is shown (copy its id, whole page, read again, and its own actions: a citation's next and previous, a sub-agent's events and pages)" },
      { keys: "F5", action: "read it again" },
      { keys: "Ctrl+T", action: "the Tasks list over the viewer; Esc gives the viewer back" },
      { keys: "Esc", action: "back to where it was opened from: the Tasks list, the page, the chat" },
      // Lane knowledge, 2026-12-24 (audits T1, keys C28): the terminal viewer.
      { keys: "Ctrl+]", action: "the terminal (/term): type in the shell, or give the keys back; while typing, every other key is the shell's" },
      { keys: "Shift+PgUp, Shift+PgDn", action: "the terminal's scrollback while typing in the shell" },
    ],
  },
  sessions: {
    title: "Sessions",
    rows: [
      { keys: "Up, Down, Enter", action: "select, switch to the session" },
      { keys: ".", action: "the actions of the selected session (pin, archive, export, stop, pause, resume, run on server, rename)" },
      { keys: "Ctrl+R", action: "rename" },
      { keys: "F5", action: "refresh the list" },
      { keys: "typing", action: "filter the list" },
    ],
  },
  page: {
    title: "A page (Library, Workflows, Compute, run form, Settings, /status, /log)",
    rows: [
      { keys: "Up, Down, PgUp, PgDn", action: "select a row; scroll /status and /log" },
      { keys: "Enter", action: "choose the row; on the run form, review what would start, then start it (Esc goes back to the fields)" },
      { keys: "Ctrl+W", action: "from 120 columns: the whole width for a page beside the chat, and back" },
      { keys: ".", action: "the actions of the selected row, or of the page (a workflow: run, code, versions, export)" },
      { keys: "r, c, v, V", action: "on a workflow's definition: run it, list its files, the next or previous version" },
      { keys: "Tab, Shift+Tab", action: "the run form's next or previous field" },
      { keys: "F5", action: "ask again" },
      { keys: "typing", action: "filter the list" },
      { keys: "Esc", action: "clear the filter; then back one page; the last closes" },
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
    { keys: "typing", action: "show only the rows with these words" },
    { keys: "Up, Down, PgUp, PgDn", action: "scroll" },
    { keys: "Esc, ?, F1", action: "close (Esc clears what you typed first)" },
  ],
};

/** The order of the places after the one the user came from. */
const FOCUS_ORDER: readonly HelpFocus[] = ["composer", "ask", "objects", "tasks", "sessions", "page", "viewer"];

/** The sections in the order the page shows them: the place the user came
 * from first, then the global table, then every other place (2026-12-30,
 * rubric-20: the card's keys were on the page only while a card was up, so
 * nobody could read them before one came). */
export function helpSections(focus: HelpFocus): KeySection[] {
  const others = FOCUS_ORDER.filter((one) => one !== focus).map((one) => FOCUS_SECTIONS[one]);
  return [FOCUS_SECTIONS[focus], GLOBAL_KEYS, ...others, FOOTER_EXCEPTIONS, ACCESSIBILITY_KEYS, PAGE_KEYS];
}
