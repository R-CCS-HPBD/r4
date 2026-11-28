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
 *  ↑↓ PgUp PgDn scroll · esc close
 * ```
 *
 * The page takes the rows of the Thread, the live line and the dock; the
 * header and footer are its own; the composer row stays (unfocused), as on
 * the Sessions page.
 */

import { type Line, type Row, type Span, MARK, SEP, displayWidth, span, truncateSpans } from "../sessions/render-kit";
import { safeText } from "../../../../r4-console-core/src/render/index";
import type { Screen } from "../state/screen";
import type { KeyRow, KeySection } from "./keys";

export interface TextPage {
  kind: "help" | "output";
  /** The header's crumb: `Help`, or the command that printed. */
  title: string;
  lines: readonly Line[];
  /** The first line shown. */
  top: number;
}

export const PAGE_FOOTER = "↑↓ PgUp PgDn scroll · esc close";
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

const lead = (keys: string): Span[] => [span(" ".repeat(INDENT)), span(keys.padEnd(KEY_COLUMN), "code")];
const under = (): Span[] => [span(" ".repeat(INDENT + KEY_COLUMN))];

/** One key row: the keys, then the action wrapped under its column. Keys
 * wider than the column stand on a line of their own. */
function rowLines(row: KeyRow, room: number): Line[] {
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

/** Output lines as page lines (plain text, one span each). The text is
 * untrusted (a workflow name, a server's error): the core's `safeText`
 * makes every control character visible, so none reaches the terminal. */
export function textLines(lines: readonly string[]): Line[] {
  return lines.map((text) => ({ spans: [span(` ${safeText(text)}`)] }));
}

export function openPage(kind: TextPage["kind"], title: string, lines: readonly Line[]): TextPage {
  return { kind, title, lines, top: 0 };
}

/** The last top that still fills the room. */
function maxTop(page: TextPage, room: number): number {
  return Math.max(0, page.lines.length - room);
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

/** One key on the page: the next page, or null when the key closes it.
 * A key the page does not use leaves it as it is. */
export function pageKey(page: TextPage, chord: string, room: number): TextPage | null {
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

function footerRow(page: TextPage, room: number, toast: string, width: number): Row {
  const more = page.lines.length > room ? `${page.top + 1}–${Math.min(page.lines.length, page.top + room)} of ${page.lines.length}${SEP}` : "";
  const spans: Span[] = toast !== "" ? [span(` ${safeText(toast)}`)] : [span(` ${more}${PAGE_FOOTER}`, "dim")];
  return { region: "footer", spans: truncateSpans(spans, width) };
}

/** The frame with the page in place of the Thread. */
export function pageScreen(screen: Screen, page: TextPage, project: string, width: number, toast: string): Screen {
  const room = pageRoom(screen);
  const shown = page.lines.slice(page.top, page.top + room).map((line): Row => ({ region: "thread", spans: truncateSpans(line.spans, width) }));
  const blank: Row[] = Array.from({ length: Math.max(0, room - shown.length) }, () => ({ region: "thread", spans: [] }));
  const crumb = [safeText(project), `${MARK.crumb} ${safeText(page.title)}`].filter((part) => part !== "").join(" ");
  const header: Row = { region: "header", spans: truncateSpans([span(` ${crumb}`, "bold")], width) };
  return { ...screen, header: [header], thread: [...shown, ...blank], live: [], dock: [], footer: [footerRow(page, room, toast, width)] };
}
