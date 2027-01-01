/**
 * F12 help overlay read-model: a pure row builder, so the display contract
 * stays unit-testable (same pattern as which-key.ts).
 *
 * UX review 2026-12-30 (tui-classic-rubric-24, decision D8): help was one
 * long list, the same wherever it was opened ("Main chords:", "Slash
 * catalog (69 verbs — live table, same rows as /tour map):", then a raw key
 * table "ctrl+g → transcript.cursor.enter"), with rows cut at the right
 * edge and no way to search. Now:
 *
 * - "On this screen" comes first and depends on where help was opened
 *   (message box idle, a reply running, a card waiting, a pane open).
 * - Then the keys, then every command grouped under plain names, then the
 *   status bar's words.
 * - Every row is wrapped to the width it is given; nothing is cut.
 * - `filter` keeps the rows that contain the typed text.
 * - The full key table (binding names, as the keymap file writes them) is
 *   searched by the filter and otherwise one row that says so.
 *
 * Still the FULL help: every catalog command with its help text and every
 * declared subcommand row; vertical room comes from the overlay's scrollbox.
 */

import type { SlashCommandEntry } from "../commands/slash";
import type { ComposerHintState } from "./composer-hints";
import { STATUS_LEGEND } from "./identity-words";
import { displayWidth } from "./markdown-wrap";

export type HelpRowTone = "accent" | "dim" | "normal";

export interface HelpRow {
  text: string;
  tone: HelpRowTone;
}

export interface HelpSubEntry {
  name: string;
  help: string;
}

/** The card that was waiting when help was opened. */
export type HelpCard = "approval" | "plan" | "question";

/** Where help was opened: picks the "On this screen" rows. */
export interface HelpContext {
  /** What the message box was doing (lib/composer-hints). */
  state: ComposerHintState;
  /** The waiting card, when `state` is "card". */
  card?: HelpCard | null;
  /** Title of the open pane, or null. */
  pane?: string | null;
  /** The keys are in the pane (F8), not in the message box. */
  paneFocused?: boolean;
  /** The open pane's own key hints (its footer), one per part. */
  paneHints?: readonly string[];
  /** The keys that add a line / stop a reply in this terminal. */
  newlineKeys?: string;
  stopKeys?: string;
}

export const DEFAULT_HELP_CONTEXT: HelpContext = { state: "idle" };

/** Section headings (also what a test and a reader look for). */
export const HELP_SECTIONS = {
  here: "On this screen",
  keys: "Keys",
  commands: "Commands",
  status: "Status bar",
  bindings: "All key bindings (advanced)",
} as const;

/** Category display order, and the plain name of each group. */
const CATEGORY_ORDER = ["project", "endpoint", "companion", "session", "ui"] as const;
const CATEGORY_TITLE: Record<string, string> = {
  project: "Projects",
  endpoint: "Models, jobs and the platform",
  companion: "This session and its agent",
  session: "This conversation",
  ui: "Panes and the console",
};

/** Plain sentences for the help texts that read worst in a list
 * ("Project lifecycle (Bun): list|current|create|switch|import|init|…"). */
export const COMMAND_HELP: Record<string, string> = {
  project: "Projects: list, create, switch, import sources, plan and run research (each verb below)",
  help: "This help: the keys of this screen, all keys, every command",
  job: "Jobs: /job <id> shows a job's attempts; list, describe <id>, cancel <id>, retry <id>",
  admin: "Operator reports: usage by person (rag-stats, corpus-attrition)",
  quota: "Your CPU and disk allowance, and how much of it is used",
  usage: "Your token usage, by model",
  tour: "Guided walkthrough of a project (/tour map lists every function)",
  connect: "Sign in and connections: status, sign in with a token, add public endpoints",
  catalog: "Catalog: skills, tool servers, code changes and sessions in one list",
  rag: "Ask your indexed documents a question",
  evidence: "Claims and retractions recorded for your work, with an optional status filter",
  grants: "What you have been given access to (read-only)",
};

/** The keys legend: the only one the overlay ships (copy never drifts).
 * Esc has one sentence: what it closes, and what it does in the message
 * box; Esc Esc has its own row. */
export const HELP_CHORDS: { key: string; meaning: string }[] = [
  { key: "Ctrl+P", meaning: "every command in one list" },
  { key: "Ctrl+/ Ctrl+.", meaning: "pick a command, then type what it needs" },
  { key: "Ctrl+Q", meaning: "quit (a second press confirms)" },
  { key: "Esc", meaning: "close what is on top: a menu, an overlay, then the pane; in the message box, clear the text" },
  { key: "Enter", meaning: "send the message / choose the marked row of a menu / answer the marked row of an approval or plan card" },
  { key: "y·n·r", meaning: "approval card: allow once / reject with feedback / reject (Esc on the card rejects too)" },
  { key: "a Enter", meaning: "approval card: always this session, a marks the row and Enter confirms it (↑/↓ mark any row, Enter answers the marked one)" },
  { key: "↑ ↓ Enter Esc", meaning: "plan card, empty message box: mark a row / confirm it / keep planning (typing a message changes the plan instead)" },
  { key: "Tab·Shift+Tab", meaning: "into a docked pane · Shift+Tab: mode chat → plan → autopilot (in Research: graph / agents / verify)" },
  { key: "F8", meaning: "keys into the open pane and back to the message box, in every pane (in a full-screen pane: closes it)" },
  { key: "F12", meaning: "this help" },
  { key: "Ctrl+C · Ctrl+D", meaning: "interrupt, then clear the message box, twice exits · exit (twice, empty message box)" },
  { key: "Esc Esc · Ctrl+R · Ctrl+S", meaning: "stop a running reply; with nothing running and an empty message box, rewind to an earlier prompt · search your earlier messages · put the draft aside and bring it back" },
  { key: "Ctrl+O · Ctrl+T · Alt+T", meaning: "show or hide details (tool calls, notices, thinking) · to-do checklist · the model's thinking" },
  { key: "PgUp · PgDn", meaning: "page the conversation (Ctrl+↑ selects a message: c copy · s save to knowledge · r retry · e edit)" },
  { key: "Ctrl+B · Ctrl+L", meaning: "let the reply go on in the background (/bg) · redraw the screen" },
  { key: "Alt+W", meaning: "the running workflow as a graph (status-bar ▶ badge) · /workflow graph [id|latest]" },
  { key: "/btw · Ctrl+Enter · ↑", meaning: "side question (no tools, not recorded) · send the waiting message now · take the waiting message back" },
];

type Pair = readonly [key: string, meaning: string];

const CARD_ROWS: Record<HelpCard, Pair[]> = {
  approval: [
    ["y", "allow this once"],
    ["a then Enter", "allow this tool for the rest of the session"],
    ["n", "reject, and tell R4 what to do instead"],
    ["r or Esc", "reject"],
    ["↑ ↓ then Enter", "mark a row and answer with it"],
  ],
  plan: [
    ["↑ ↓", "mark a choice"],
    ["Enter", "confirm the marked choice"],
    ["Esc", "keep planning: nothing runs"],
    ["type a message", "change the plan instead of answering"],
  ],
  question: [["the card's keys", "answer the question on the card: it names its keys"]],
};

/** The rows of the message box, by what it was doing. */
function chatRows(context: HelpContext): Pair[] {
  const newline = context.newlineKeys ?? "Alt+Enter";
  const stop = context.stopKeys ?? "Esc Esc";
  const table: Record<ComposerHintState, Pair[]> = {
    idle: [
      ["type, then Enter", "send a message to R4"],
      ["/", "commands: type / and a name, Tab completes it, Enter runs it"],
      ["Ctrl+P", "every command in one list"],
      ["Esc Esc", "rewind: go back to an earlier prompt"],
      [newline, "a new line in the message"],
      ["↑ ↓", "your earlier messages"],
      ["PgUp PgDn", "page the conversation"],
      ["Ctrl+O", "show or hide details (tool calls, notices, thinking)"],
    ],
    draft: [
      ["Enter", "send the message"],
      ["Esc", "clear the message box (↑ brings the text back)"],
      [newline, "a new line in the message"],
      ["Ctrl+S", "put the draft aside; Ctrl+S again brings it back"],
    ],
    streaming: [
      [stop, "stop the reply"],
      ["type, then Enter", "your next message waits until the reply ends (Ctrl+Enter sends it now)"],
      ["Ctrl+B", "let the reply go on in the background"],
      ["PgUp PgDn", "page the conversation"],
    ],
    card: CARD_ROWS[context.card ?? "question"],
    shell: [
      ["Enter", "run the command in your shell"],
      ["Esc", "leave shell mode"],
    ],
  };
  return table[context.state];
}

const CHAT_TITLE: Record<ComposerHintState, string> = {
  idle: "The message box is empty",
  draft: "You are writing a message",
  streaming: "R4 is replying",
  card: "A card is waiting for your answer",
  shell: "Shell mode (the line starts with !)",
};

/** The pane's rows: where the keys are, how to move them, the pane's own keys. */
function paneRows(context: HelpContext): Pair[] {
  const focused = context.paneFocused === true;
  const rows: Pair[] = [
    ["F8", focused ? "move the keys back to the message box" : "move the keys into the pane"],
    ["Esc", focused ? "close the pane" : "close the pane (when the message box is empty and nothing runs)"],
  ];
  const own = (context.paneHints ?? []).filter(Boolean);
  if (own.length > 0) rows.push([focused ? "in the pane" : "in the pane (after F8)", own.join(" · ")]);
  return rows;
}

interface Item {
  head: Line;
  subs: Line[];
}

/** One logical row before wrapping: `lead` is kept whole on the first
 * row, `body` wraps beside it. */
interface Line {
  lead: string;
  body: string;
  tone: HelpRowTone;
}

interface Section {
  title: string;
  items: Item[];
  /** Shown only when the filter matched something in it. */
  searchOnly?: boolean;
  /** Shown under the title when the section is collapsed. */
  pointer?: string;
}

const KEY_COLS = 24;

function pairItem([key, meaning]: Pair): Item {
  return { head: { lead: `  ${key.padEnd(KEY_COLS, " ")} `, body: meaning, tone: "normal" }, subs: [] };
}

function noteItem(text: string, tone: HelpRowTone = "dim"): Item {
  return { head: { lead: "  ", body: text, tone }, subs: [] };
}

function hereSection(context: HelpContext): Section {
  const items: Item[] = [];
  if (context.pane) {
    const where = context.paneFocused ? "the keys are in it" : "the keys are in the message box";
    items.push(noteItem(`The ${context.pane} pane is open; ${where}`, "accent"));
    items.push(...paneRows(context).map(pairItem));
  }
  if (!context.paneFocused) {
    items.push(noteItem(CHAT_TITLE[context.state], "accent"));
    items.push(...chatRows(context).map(pairItem));
  }
  return { title: HELP_SECTIONS.here, items };
}

function commandItem(entry: SlashCommandEntry, projectSubs: HelpSubEntry[]): Item {
  // /project carries its verb table on the Bun-only PROJECT_SUBCOMMANDS
  // (never on entry.subs — the slash bar owns that grammar hardcoded).
  const subs: HelpSubEntry[] = entry.name === "project" ? projectSubs : (entry.subs ?? []);
  // argsHint only when no sub rows follow — sub rows already carry usage.
  const usage = entry.argsHint && subs.length === 0 ? ` ${entry.argsHint}` : "";
  const aliases = entry.aliases?.length ? ` (alias: ${entry.aliases.map((a) => `/${a}`).join(", ")})` : "";
  return {
    head: { lead: "  ", body: `/${entry.name}${usage} — ${COMMAND_HELP[entry.name] ?? entry.help}${aliases}`, tone: "normal" },
    subs: subs.map((sub) => ({ lead: "    ", body: `· ${sub.name} — ${sub.help}`, tone: "dim" as const })),
  };
}

function orderedCategories(byCat: Map<string, SlashCommandEntry[]>): string[] {
  const known = CATEGORY_ORDER as readonly string[];
  return [
    ...CATEGORY_ORDER.filter((cat) => byCat.has(cat)),
    ...[...byCat.keys()].filter((cat) => !known.includes(cat)).sort(),
  ];
}

function commandSections(entries: SlashCommandEntry[], projectSubs: HelpSubEntry[]): Section[] {
  const byCat = new Map<string, SlashCommandEntry[]>();
  for (const entry of entries) {
    const key = entry.category ?? "other";
    byCat.set(key, [...(byCat.get(key) ?? []), entry]);
  }
  return orderedCategories(byCat).map((cat) => {
    const list = [...(byCat.get(cat) ?? [])].sort((a, b) => a.name.localeCompare(b.name));
    return {
      title: `${HELP_SECTIONS.commands}: ${CATEGORY_TITLE[cat] ?? cat} (${list.length})`,
      items: list.map((entry) => commandItem(entry, projectSubs)),
    };
  });
}

/** The raw key table (`ctrl+g → transcript.cursor.enter`): the names the
 * keymap file uses. Group rows (`◇ group`) head the rows under them. */
function bindingSection(keyRows: string[]): Section {
  const items: Item[] = [];
  for (const row of keyRows) {
    const heading = row.startsWith("◇");
    const line: Line = { lead: heading ? "  " : "    ", body: row.trim(), tone: "dim" };
    const group = items[items.length - 1];
    if (heading || !group) items.push({ head: line, subs: [] });
    else group.subs.push(line);
  }
  return {
    title: HELP_SECTIONS.bindings,
    items,
    searchOnly: true,
    pointer: "Type a key (ctrl+g) or a word to search the full key table; /keybindings says how to change a key.",
  };
}

function lineText(line: Line): string {
  return `${line.lead}${line.body}`;
}

function matches(line: Line, needle: string): boolean {
  return lineText(line).toLowerCase().includes(needle);
}

/** An item under the filter: whole when its head matches, else its head
 * with the sub rows that match; null when nothing does. */
function filterItem(item: Item, needle: string): Item | null {
  if (matches(item.head, needle)) return item;
  const subs = item.subs.filter((sub) => matches(sub, needle));
  return subs.length > 0 ? { head: item.head, subs } : null;
}

function filterSection(section: Section, needle: string): Section | null {
  if (!needle) return section.searchOnly ? { ...section, items: [noteItem(section.pointer ?? "")] } : section;
  const items = section.items.flatMap((item) => filterItem(item, needle) ?? []);
  return items.length > 0 ? { ...section, items } : null;
}

/** Words of `text` packed into rows of at most `width` cells. A word wider
 * than the row is cut across rows (no cell is dropped). */
export function wrapWords(text: string, width: number): string[] {
  const room = Math.max(1, width);
  const rows: string[] = [];
  let current = "";
  for (const word of text.split(" ")) {
    let rest = word;
    const joined = current ? `${current} ${rest}` : rest;
    if (displayWidth(joined) <= room) {
      current = joined;
      continue;
    }
    if (current) rows.push(current);
    while (displayWidth(rest) > room) {
      rows.push(rest.slice(0, room));
      rest = rest.slice(room);
    }
    current = rest;
  }
  rows.push(current);
  return rows;
}

/** Below this body width a row's lead goes on a row of its own. */
const MIN_BODY_COLS = 24;

/** One logical row as display rows: the body wraps beside the lead, with a
 * hanging indent; without a width the row is one line. */
function wrapLine(line: Line, width: number | undefined): HelpRow[] {
  const row = (text: string): HelpRow => ({ text, tone: line.tone });
  if (width === undefined) return [row(lineText(line))];
  const leadCols = displayWidth(line.lead);
  if (width - leadCols >= MIN_BODY_COLS) {
    const pad = " ".repeat(leadCols);
    return wrapWords(line.body, width - leadCols).map((part, index) => row(`${index === 0 ? line.lead : pad}${part}`));
  }
  // Narrow: the lead (a key) alone, the body under it.
  const lead = line.lead.trimEnd();
  const body = wrapWords(line.body, width - 4).map((part) => row(`    ${part}`));
  return lead.trim() ? [row(lead), ...body] : body;
}

/** A heading as display rows (wrapped like every other row). */
function headingRows(text: string, width: number | undefined): HelpRow[] {
  return wrapLine({ lead: "", body: text, tone: "accent" }, width);
}

function sectionRows(section: Section, width: number | undefined): HelpRow[] {
  const rows: HelpRow[] = [{ text: "", tone: "dim" }, ...headingRows(section.title, width)];
  for (const item of section.items) {
    rows.push(...wrapLine(item.head, width));
    for (const sub of item.subs) rows.push(...wrapLine(sub, width));
  }
  return rows;
}

export const HELP_TITLE = "help — F12 opens it · Esc closes · type to search";

/**
 * Build every overlay row: the title, "On this screen" for `context`, the
 * keys, the FULL command catalog grouped under plain names (one row per
 * command with its help text + one row per subcommand), the status bar's
 * words, and the key table (searched, not listed). With `width` every row
 * is wrapped to it; with `filter` only the rows that contain it are kept.
 */
export function buildHelpRows(opts: {
  entries: SlashCommandEntry[];
  keyRows: string[];
  projectSubs: HelpSubEntry[];
  context?: HelpContext;
  filter?: string;
  width?: number;
  /** A short terminal: no title row and no blank row above the first
   * heading (the overlay's search line and footer say the same). */
  compact?: boolean;
}): HelpRow[] {
  const needle = (opts.filter ?? "").trim().toLowerCase();
  const sections: Section[] = [
    hereSection(opts.context ?? DEFAULT_HELP_CONTEXT),
    { title: HELP_SECTIONS.keys, items: HELP_CHORDS.map((chord) => pairItem([chord.key, chord.meaning])) },
    ...commandSections(opts.entries, opts.projectSubs),
    { title: HELP_SECTIONS.status, items: STATUS_LEGEND.map((text) => noteItem(text, "normal")) },
    bindingSection(opts.keyRows),
  ];
  const kept = sections.flatMap((section) => filterSection(section, needle) ?? []);
  const rows: HelpRow[] = opts.compact ? [] : headingRows(HELP_TITLE, opts.width);
  for (const section of kept) rows.push(...sectionRows(section, opts.width));
  if (opts.compact && rows[0]?.text === "") rows.shift();
  if (kept.length === 0) {
    rows.push({ text: "", tone: "dim" });
    rows.push(...wrapLine(noteItem(`Nothing in help contains "${(opts.filter ?? "").trim()}". Backspace changes the search; Esc clears it.`).head, opts.width));
  }
  return rows;
}
