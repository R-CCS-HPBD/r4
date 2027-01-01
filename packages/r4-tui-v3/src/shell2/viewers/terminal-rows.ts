/**
 * The interactive terminal as rows (audit T1, 2026-12-24): the xterm buffer
 * of the one PTY session (`../../terminal/pty-session.ts`) as lines of the
 * core's spans. Pure: a buffer in, lines out.
 *
 * A span is a style name, not a colour (`render/spans.ts`), so a cell's
 * colour is read as the nearest name the theme already has: red is `failed`,
 * green `done`, yellow `blocked`, blue and cyan `running`, magenta `code`,
 * the dark grey of the bright set `dim`; bold and dim cells keep their
 * weight. A 256-cube or RGB colour, a background colour and reverse video
 * are not drawn. What that costs is written in `README.md` ("The terminal").
 *
 * The cursor is one cell: a block (`█`, `_` with `--ascii`) on an empty
 * cell, the cell's own character underlined (`link`) on a full one. Hollow
 * (`▁`) while the keys are not the shell's, so the eye sees where they go.
 */

import { type Line, type Span, type Style, span } from "../../../../r4-console-core/src/render/index";

/** One cell of the buffer, as `@xterm/headless` gives it. */
export interface ShellCell {
  getChars(): string;
  getWidth(): number;
  getFgColorMode(): number;
  getFgColor(): number;
  isBold(): number;
  isDim(): number;
}

export interface ShellBufferLine {
  length: number;
  getCell(x: number): ShellCell | undefined;
}

/** The part of the xterm buffer this module reads. */
export interface ShellBuffer {
  length: number;
  getLine(y: number): ShellBufferLine | undefined;
}

export interface ShellRowsInput {
  cols: number;
  rows: number;
  /** The buffer line of the first row shown. */
  top: number;
  /** The cursor's cell (a buffer line and a column); null: not drawn. */
  cursor: { x: number; y: number } | null;
  /** The keys go to the shell: a solid cursor. Else a hollow one. */
  typing: boolean;
  ascii?: boolean;
}

export const CURSOR_BLOCK = "█";
export const CURSOR_HOLLOW = "▁";
export const CURSOR_ASCII = "_";

/** The 8 base colours (and their bright twins, index + 8) as style names. */
const BASE_STYLES: readonly (Style | undefined)[] = [undefined, "failed", "done", "blocked", "running", "code", "running", undefined];

/** xterm's colour modes as `getFgColorMode` reports them (checked against
 * `@xterm/headless` 2026-12-24): the 16-colour and the 256-colour palettes
 * carry an index; 0 is the default colour, 0x3000000 an RGB value. */
export const MODE_P16 = 0x1000000;
export const MODE_P256 = 0x2000000;

/** The style of a palette index 0–15; an index of the 256 cube has none. */
function paletteStyle(index: number): Style | undefined {
  if (index < 0 || index > 15) return undefined;
  // Bright black is the terminal's dark grey: comments, `ls` of ignored files.
  if (index === 8) return "dim";
  return BASE_STYLES[index % 8];
}

function colourStyle(cell: ShellCell): Style | undefined {
  const mode = cell.getFgColorMode();
  return mode === MODE_P16 || mode === MODE_P256 ? paletteStyle(cell.getFgColor()) : undefined;
}

/** The one style of a cell: its colour's name, else its weight. */
export function cellStyle(cell: ShellCell): Style | undefined {
  const colour = colourStyle(cell);
  if (colour !== undefined) return colour;
  if (cell.isBold()) return "bold";
  return cell.isDim() ? "dim" : undefined;
}

function cursorSpan(chars: string, input: ShellRowsInput): Span {
  if (chars.trim() !== "") return span(chars, input.typing ? "link" : "dim");
  if (input.ascii === true) return span(CURSOR_ASCII, input.typing ? "bold" : "dim");
  return input.typing ? span(CURSOR_BLOCK, "running") : span(CURSOR_HOLLOW, "dim");
}

/** Runs of one style joined: a row of 80 plain cells is one span. */
function pushRun(spans: Span[], text: string, style: Style | undefined): void {
  const last = spans.at(-1);
  if (last !== undefined && last.style === style && last.href === undefined) last.text += text;
  else spans.push(span(text, style));
}

/** Styles whose blanks show nothing: a row ends at its last mark. */
const BLANK_STYLES: ReadonlySet<Style | undefined> = new Set<Style | undefined>([undefined, "bold", "dim", "failed", "done", "blocked", "running", "code"]);

/** Trailing blanks of a row carry nothing (the cursor's span is kept). */
function trimRow(spans: Span[], cursor: Span | undefined): Span[] {
  while (spans.length > 0) {
    const last = spans[spans.length - 1] as Span;
    if (last === cursor || !BLANK_STYLES.has(last.style)) break;
    const cut = last.text.trimEnd();
    if (cut !== "") {
      last.text = cut;
      break;
    }
    spans.pop();
  }
  return spans;
}

function rowSpans(line: ShellBufferLine | undefined, y: number, input: ShellRowsInput): Span[] {
  const spans: Span[] = [];
  const cursorX = input.cursor !== null && input.cursor.y === y ? input.cursor.x : -1;
  let cursor: Span | undefined;
  for (let x = 0; x < input.cols; x += 1) {
    const cell = line?.getCell(x);
    // The second half of a wide character has width 0: its glyph is drawn already.
    if (cell !== undefined && cell.getWidth() === 0) continue;
    const chars = cell?.getChars() || " ";
    if (x !== cursorX) {
      pushRun(spans, chars, cell === undefined ? undefined : cellStyle(cell));
      continue;
    }
    cursor = cursorSpan(chars, input);
    spans.push(cursor);
  }
  return trimRow(spans, cursor);
}

/** `input.rows` lines of the buffer from `input.top`, each at most
 * `input.cols` columns; a line the buffer has not is an empty row. */
export function shellLines(buffer: ShellBuffer, input: ShellRowsInput): Line[] {
  return Array.from({ length: Math.max(0, input.rows) }, (_unused, index): Line => {
    const y = input.top + index;
    return { spans: rowSpans(buffer.getLine(y), y, input) };
  });
}
