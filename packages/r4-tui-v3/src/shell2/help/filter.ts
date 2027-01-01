/**
 * Typing on the help page narrows it, as on every list (2026-12-25, UX
 * review finding 15: the page has some 150 rows and could only be
 * scrolled). Pure: the page's lines and what was typed in, the lines to
 * show out.
 *
 * The page is lines, not rows: a row is the line whose second span is a
 * key (`code`) and the wrapped lines under it. It is shown whole when every
 * typed word is in it; a section whose title has every word is shown whole.
 */

import { type Line, span } from "../sessions/render-kit";

interface HelpRow {
  lines: Line[];
  text: string;
}

interface HelpBlock {
  title: Line | undefined;
  rows: HelpRow[];
}

function plain(line: Line): string {
  return line.spans.map((one) => one.text).join("");
}

function isTitle(line: Line): boolean {
  return line.spans.length === 1 && line.spans[0]?.style === "bold";
}

function addLine(block: HelpBlock, line: Line): void {
  const last = block.rows.at(-1);
  if (last === undefined || line.spans[1]?.style === "code") block.rows.push({ lines: [line], text: plain(line) });
  else {
    last.lines.push(line);
    last.text = `${last.text} ${plain(line).trim()}`;
  }
}

function blocksOf(lines: readonly Line[]): HelpBlock[] {
  const blocks: HelpBlock[] = [{ title: undefined, rows: [] }];
  for (const line of lines) {
    if (isTitle(line)) blocks.push({ title: line, rows: [] });
    else if (line.spans.length > 0) addLine(blocks.at(-1) as HelpBlock, line);
  }
  return blocks;
}

/** The lines `filter` leaves; all of them for a blank one. */
export function filterHelp(lines: readonly Line[], filter: string): readonly Line[] {
  const words = filter.toLowerCase().split(/\s+/u).filter((word) => word !== "");
  if (words.length === 0) return lines;
  const has = (text: string): boolean => words.every((word) => text.toLowerCase().includes(word));
  const shown = blocksOf(lines).flatMap((block): Line[] => {
    if (block.title === undefined) return [];
    const rows = has(plain(block.title)) ? block.rows : block.rows.filter((row) => has(row.text));
    return rows.length === 0 ? [] : [block.title, ...rows.flatMap((row) => row.lines), { spans: [] }];
  });
  return shown.length > 0 ? shown : [{ spans: [span(` nothing here matches "${filter.trim()}"`, "dim")] }];
}
