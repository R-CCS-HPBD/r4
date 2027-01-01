/**
 * A page of text over the Thread (lane UX-S6c): the `?` help page and the
 * command output page are the same thing, a title and lines that scroll.
 * Pure: `pageKey` gives the next state, `pageScreen` the frame.
 *
 * ```
 *  example › Help
 *  THE COMPOSER
 *    Tab                     complete the highlighted command or file
 *  EVERYWHERE
 *    Enter                   send; while a turn runs, queue
 *  ⋯
 *     read-only · 1–20 of 96
 *  glm-5.3 · chat · ctx 9%                             ↑↓ scroll · esc close
 * ```
 *
 * The page is a pane (`../pane.ts`, lane ux 2026-12-04), as every page and
 * the Sessions inbox: it takes the rows of the Thread, the live line and
 * the dock; `read-only` and the window's position stand in the composer's
 * place; the footer names its keys from `../keys-vocab.ts`.
 */

import { type Line, type Row, type Span, SEP, displayWidth, justify, span, truncateSpans } from "../sessions/render-kit";
import { padColumns, safeText } from "../../../../r4-console-core/src/render/index";
import { KEY, escKey, helpKey } from "../keys-vocab";
import { shownText } from "../settings/active";
import { type PaneChrome, READ_ONLY, bareChrome, hintPrompt, paneScreen, positionText } from "../pane";
import type { Screen } from "../state/screen";
import { filterRow } from "../tasks/panel";
import { filterHelp } from "./filter";
import type { KeyRow, KeySection } from "./keys";

export interface TextPage {
  kind: "help" | "output";
  /** The header's crumb: `Help`, or the command that printed. */
  title: string;
  lines: readonly Line[];
  /** The first line shown. */
  top: number;
  /** What was typed on the help page (2026-12-25): `lines` stays the whole
   * page, `shownLines` is what it leaves. Absent: nothing. */
  filter?: string;
}

/** The lines on screen (`top` counts over these). */
export function shownLines(page: TextPage): readonly Line[] {
  return page.filter ? filterHelp(page.lines, page.filter) : page.lines;
}

/** The keys the footer of a command's output names (`../keys-vocab.ts`). */
export const PAGE_FOOTER_KEYS: readonly string[] = [KEY.scroll, KEY.close];
/** The same as one line (until 2026-12-04 the footer was this string). */
export const PAGE_FOOTER = PAGE_FOOTER_KEYS.join(SEP);
const KEY_COLUMN = 24;
const INDENT = 2;

/** Words of `text` in lines of at most `width` columns (a word longer
 * than the width is its own line; the row cut ends it). */
export function wrapWords(text: string, width: number): string[] {
  const lines: string[] = [];
  let current = "";
  for (const word of text.split(/\s+/u).filter((one) => one !== "")) {
    const next = current === "" ? word : `${current} ${word}`;
    if (current !== "" && displayWidth(next) > width) {
      lines.push(current);
      current = word;
    } else current = next;
  }
  return current === "" ? [] : [...lines, current];
}

// Padded by display columns: `Pg↑↓` and a CJK key name are not their length.
const lead = (keys: string): Span[] => [span(" ".repeat(INDENT)), span(padColumns(keys, KEY_COLUMN), "code")];
const under = (): Span[] => [span(" ".repeat(INDENT + KEY_COLUMN))];

/** One key row: the keys, then the action wrapped under its column. Keys
 * wider than the column stand on a line of their own. */
function rowLines(source: KeyRow, room: number): Line[] {
  // The help is the console's own words: all of them in the set in use.
  const row = { keys: shownText(source.keys), action: shownText(source.action) };
  const parts = wrapWords(row.action, room);
  if (displayWidth(row.keys) >= KEY_COLUMN) {
    return [{ spans: lead(row.keys) }, ...parts.map((part) => ({ spans: [...under(), span(` ${part}`)] }))];
  }
  const [first = "", ...rest] = parts;
  return [{ spans: [...lead(row.keys), span(` ${first}`)] }, ...rest.map((part) => ({ spans: [...under(), span(` ${part}`)] }))];
}

function sectionLines(section: KeySection, width: number): Line[] {
  const room = Math.max(10, width - INDENT - KEY_COLUMN - 1);
  const title: Line = { spans: [span(` ${section.title.toUpperCase()}`, "bold")] };
  return [title, ...section.rows.flatMap((row) => rowLines(row, room)), { spans: [] }];
}

/** The help page's lines: each section, then the commands that take you
 * somewhere (`commands`: verbs and where they go). */
export function helpLines(sections: readonly KeySection[], commands: KeySection, width: number): Line[] {
  return [...sections, commands].flatMap((section) => sectionLines(section, width));
}

export interface HelpPageInput {
  /** The console's version (`package.json`). */
  version: string;
  /** The key sections (`helpSections`, then the extra ones). */
  sections: readonly KeySection[];
  /** The commands that take you somewhere (`navigationRows`). */
  commands: KeySection;
  /** Every command of the catalog (`catalogSection`). */
  catalog: KeySection;
  /** Sections after the catalog: what changed from the previous console
   * (2026-12-30, rubric-20: migration notes stand apart, last). */
  last?: readonly KeySection[];
  width: number;
}

/** The whole help page: the version, the keys, where the navigation verbs
 * go, every command of the catalog, then the `last` sections. */
export function helpPageLines(input: HelpPageInput): Line[] {
  const keys = helpLines(input.sections, input.commands, input.width);
  const last = (input.last ?? []).flatMap((section) => sectionLines(section, input.width));
  return [versionLine(input.version), ...keys, ...sectionLines(input.catalog, input.width), ...last];
}

/** The first line that names `/topic` as a command row; -1: none. */
export function topicLine(lines: readonly Line[], topic: string): number {
  const needle = `/${topic.replace(/^\//u, "").toLowerCase()}`;
  return lines.findIndex((line) => {
    const keys = (line.spans[1]?.text ?? "").trim().toLowerCase();
    return keys === needle || keys.startsWith(`${needle} `);
  });
}

/** One line in rows of at most `room` columns: a line that fits stays as
 * it is (its column spacing too); a longer one wraps at words, under its
 * own indent. */
function wrapLine(text: string, room: number): string[] {
  if (displayWidth(text) <= room) return [text];
  const indent = /^\s*/u.exec(text)?.[0] ?? "";
  const parts = wrapWords(text, Math.max(10, room - indent.length));
  return parts.length === 0 ? [text] : parts.map((part) => `${indent}${part}`);
}

/** Output lines as page lines (plain text, one span each), wrapped to
 * `width` when given (a long `/keybindings` path, `/files` usage). The
 * text is untrusted (a workflow name, a server's error): the core's
 * `safeText` makes every control character visible, so none reaches the
 * terminal. */
export function textLines(lines: readonly string[], width?: number): Line[] {
  const room = width === undefined ? Number.MAX_SAFE_INTEGER : Math.max(10, width - 2);
  return lines.flatMap((text) => wrapLine(safeText(text), room)).map((text) => ({ spans: [span(` ${text}`)] }));
}

/** `— title —`: a section title in a command's output (`/tour map`). */
const OUTPUT_TITLE = /^\s*— (.+) —\s*$/u;
/** `  /name — what it does`, and a sub row `    · name — what it does`. */
const OUTPUT_COMMAND = /^(\s*)((?:\/|· )\S(?:[^—]*\S)?) — (.+)$/u;

type OutputRule = [RegExp, (match: RegExpExecArray, width: number) => Line[]];

function outputTitle(match: RegExpExecArray, width: number): Line[] {
  const parts = wrapWords(match[1] ?? "", Math.max(10, width - 2));
  return [{ spans: [] }, ...parts.map((part) => ({ spans: [span(` ${part}`, "bold")] }))];
}

/** A command row as the help page draws one: the name in its column, the
 * text wrapped under its own; a sub row one step in. */
function outputCommand(match: RegExpExecArray, width: number): Line[] {
  const [, indent = "", keys = "", action = ""] = match;
  const depth = indent.length >= 4 ? "  " : "";
  return rowLines({ keys: `${depth}${keys}`, action }, Math.max(10, width - INDENT - KEY_COLUMN - 1));
}

const OUTPUT_RULES: readonly OutputRule[] = [
  [OUTPUT_TITLE, outputTitle],
  [OUTPUT_COMMAND, outputCommand],
];

function outputLine(text: string, width: number): Line[] {
  for (const [pattern, build] of OUTPUT_RULES) {
    const match = pattern.exec(text);
    if (match) return build(match, width);
  }
  return wrapLine(text, Math.max(10, width - 2)).map((part) => ({ spans: [span(` ${part}`)] }));
}

/** A command's output as page lines (QA 2026-12-14: "/tour map output
 * should be composed/styled"; it was one colour, each line cut or wrapped
 * as it came). A `— title —` line is a bold section title with a blank
 * line above, a `/name — text` line is a row of the help page (name
 * column, text wrapped under it); any other line is `textLines`' line.
 * The text is untrusted: `safeText` first, as there. */
export function outputLines(lines: readonly string[], width: number): Line[] {
  const out = lines.flatMap((text) => outputLine(safeText(text), width));
  return out[0]?.spans.length === 0 ? out.slice(1) : out;
}

/** The help page's first line: which console this is. */
export function versionLine(version: string): Line {
  return { spans: [span(` r4 console v${version}`, "dim")] };
}

export function openPage(kind: TextPage["kind"], title: string, lines: readonly Line[]): TextPage {
  return { kind, title, lines, top: 0 };
}

/** The last top that still fills the room. */
function maxTop(page: TextPage, room: number): number {
  return Math.max(0, shownLines(page).length - room);
}

const SCROLL: Readonly<Record<string, (top: number, room: number) => number>> = {
  up: (top) => top - 1,
  down: (top) => top + 1,
  pageup: (top, room) => top - Math.max(1, room - 1),
  pagedown: (top, room) => top + Math.max(1, room - 1),
  home: () => 0,
  end: () => Number.MAX_SAFE_INTEGER,
};

export const CLOSE_KEYS: ReadonlySet<string> = new Set(["escape", "?", "f1"]);

/** A key that types: on the output page it closes the page and goes on to
 * the composer (`/usage` typed over `/theme list`'s output runs). */
export function typesText(chord: string): boolean {
  return [...chord].length === 1 && !CLOSE_KEYS.has(chord);
}

/** The longest filter. */
const FILTER_MAX = 100;

/** The filter after `chord` on the help page; undefined: no such key. Esc
 * empties a filter first; with one typed `?` is text (F1 closes always). */
function filterAfter(filter: string, chord: string): string | undefined {
  if (chord === "ctrl+u" || (chord === "escape" && filter !== "")) return "";
  if (chord === "backspace") return [...filter].slice(0, -1).join("");
  const text = typedCharacter(filter, chord);
  if (text === undefined) return undefined;
  return [...filter].length < FILTER_MAX ? filter + text : filter;
}

/** The character `chord` types; an empty filter takes no blank and no `?`. */
function typedCharacter(filter: string, chord: string): string | undefined {
  const text = chord === "space" ? " " : chord;
  if ([...text].length !== 1 || text < " ") return undefined;
  return filter === "" && (text === "?" || text === " ") ? undefined : text;
}

/** One key on the page: the next page, or null when the key closes it.
 * A key the page does not use leaves it as it is. Typing narrows the help
 * page, as every list (2026-12-25). */
export function pageKey(page: TextPage, chord: string, room: number): TextPage | null {
  const typed = page.filter ?? "";
  const filter = page.kind === "help" ? filterAfter(typed, chord) : undefined;
  if (filter !== undefined) return filter === typed ? page : { ...page, filter, top: 0 };
  if (CLOSE_KEYS.has(chord)) return null;
  const step = Object.hasOwn(SCROLL, chord) ? SCROLL[chord] : undefined;
  if (!step) return page;
  const top = Math.min(maxTop(page, room), Math.max(0, step(page.top, room)));
  return top === page.top ? page : { ...page, top };
}

/** Rows the page body gets in a frame. */
export function pageRoom(screen: Screen): number {
  return screen.thread.length + screen.live.length + screen.dock.length;
}

/** ` › type to filter`, the row of every list, and where the window is. */
function filterPrompt(filter: string, where: string, width: number): Span[] {
  const right = where === "" ? [] : [span(where, "dim")];
  return justify(filterRow(filter, Math.max(1, width - displayWidth(where) - 3)).spans, right, width);
}

/** The frame with the page in place of the Thread, as a pane
 * (`../pane.ts`): `project › Help` in the header, the lines, `read-only`
 * (the filter row on the help page) and where the window is (`1–20 of 96`)
 * in the composer's place, the keys
 * in the footer. `chrome` is the session's (`paneChrome`); without one the
 * footer has the keys and the toast alone. */
export function pageScreen(screen: Screen, page: TextPage, project: string, width: number, toast: string, chrome?: PaneChrome): Screen {
  const room = pageRoom(screen);
  const top = Math.min(page.top, maxTop(page, room));
  const lines = shownLines(page);
  const body = lines.slice(top, top + room).map((line): Row => ({ region: "thread", spans: truncateSpans(line.spans, width) }));
  const pane = {
    crumbs: [page.title],
    body,
    prompt: page.kind === "help" ? filterPrompt(page.filter ?? "", positionText(top, room, lines.length), width) : hintPrompt(READ_ONLY, positionText(top, room, lines.length)),
    keys: [KEY.scroll, escKey({ filter: page.filter })],
    // `?` and F1 close this page: it names no help key.
    help: helpKey("none"),
  };
  return paneScreen(screen, pane, { ...(chrome ?? bareChrome(project)), toast }, width);
}
