/**
 * Reading a bridge reply as rows (lane knowledge, 2026-12-24): the small
 * helpers `library.ts` keeps private, for the pages added beside it
 * (`changes.ts`, `catalog.ts`, `knowledge.ts`, `skill.ts`). Pure; never
 * throws; text from the wire is made one line.
 */

import { type Span, SEP, span, wrapSpans } from "../../../../r4-console-core/src/render/index";
import { oneLine } from "../sessions/entry";
import type { DocLine } from "./types";

export type Rec = Record<string, unknown>;

/** A text field of a reply: a string as one line, anything else "". */
export function text(value: unknown): string {
  return typeof value === "string" ? oneLine(value) : "";
}

export function isRec(value: unknown): value is Rec {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function rec(value: unknown): Rec {
  return isRec(value) ? value : {};
}

/** The plain-object entries of the list under `key`; else []. */
export function rowsUnder(reply: unknown, key: string): Rec[] {
  const list = rec(reply)[key];
  return Array.isArray(list) ? list.filter(isRec) : [];
}

/** A finite number, or null. */
export function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** The non-empty parts joined with the core's SEP. */
export function join(parts: readonly string[]): string {
  return parts.filter((part) => part !== "").join(SEP);
}

/** The day of an ISO timestamp (`2026-12-24`); "" for anything else. */
export function day(value: unknown): string {
  const stamp = text(value);
  return /^\d{4}-\d{2}-\d{2}/u.test(stamp) ? stamp.slice(0, 10) : "";
}

// ── document lines (a detail page) ─────────────────────────────────────────

const LABEL_COLS = 14;

/** A heading line of a detail page. */
export function headingLine(words: string): DocLine {
  return [span(words, "heading")];
}

/** Words wrapped to `width`, one document line per row; "" gives none. */
export function proseLines(words: string, width: number, style?: Span["style"]): DocLine[] {
  if (words === "") return [];
  return wrapSpans([span(words, style)], Math.max(10, width - 1));
}

// A control character of a file's text never reaches the terminal (an
// escape sequence in a previewed asset would be obeyed); a tab is two blanks.
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/gu;

/** A block of file or JSON text: each line keeps its indentation, also on
 * the rows it wraps to (a payload drawn flush left reads as a flat list). */
export function codeLines(block: string, width: number): DocLine[] {
  return block.split("\n").flatMap((line) => codeLine(line.replace(/\t/gu, "  ").replace(CONTROL, "").trimEnd(), width));
}

function codeLine(line: string, width: number): DocLine[] {
  const body = line.trimStart();
  const indent = " ".repeat(Math.min(line.length - body.length, Math.floor(width / 2)));
  const rows = wrapSpans([span(body === "" ? " " : body, "code")], Math.max(10, width - 1 - indent.length));
  return rows.map((row) => (indent === "" ? row : [span(indent), ...row]));
}

/** `label  value`, the value wrapped under itself; a "" value gives no
 * line (a field the server did not send is not drawn as a blank). */
export function fieldLines(label: string, value: string, width: number): DocLine[] {
  if (value === "") return [];
  const room = Math.max(10, width - LABEL_COLS - 1);
  return wrapSpans([span(value)], room).map((row, index) => [span((index === 0 ? label : "").padEnd(LABEL_COLS), "dim"), ...row]);
}

/** Field lines of `[label, value]` pairs, in order. */
export function fieldsLines(pairs: ReadonlyArray<readonly [string, string]>, width: number): DocLine[] {
  return pairs.flatMap(([label, value]) => fieldLines(label, value, width));
}
