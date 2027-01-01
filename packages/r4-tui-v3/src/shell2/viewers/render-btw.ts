/**
 * The page of the side questions (`/btw`, 2026-12-25): the newest first and
 * open, the older ones folded to their question. Pure.
 */

import { type GlyphOptions, type Line, type StateKey, span, stateGlyph } from "../../../../r4-console-core/src/render/index";
import { listCursor, rowOpen } from "./list-keys";
import { rowLead } from "./render-agent";
import { blank, prose, safe } from "./render-team";
import type { SideQuestion } from "./side-questions";
import type { ViewerItem, ViewerList } from "./types";
import { wrapLine } from "./wrap";

export const BTW_NOTE = "beside the chat: not recorded, no turn";
export const BTW_EMPTY = "no side question: /btw <question> asks one";
const ANSWER_INDENT = 4;

const STATES: Readonly<Record<SideQuestion["state"], { key: StateKey; word: string }>> = {
  answering: { key: "running", word: "answering…" },
  answered: { key: "done", word: "answered" },
  failed: { key: "failed", word: "failed" },
};

function answerRows(one: SideQuestion, width: number, options: GlyphOptions): Line[] {
  const { key, word } = STATES[one.state];
  if (one.state === "answered") return prose(one.text, width, ANSWER_INDENT);
  const text = one.state === "failed" ? `${stateGlyph(key, options)} ${word}: ${safe(one.text)}` : `${stateGlyph(key, options)} ${word}`;
  return wrapLine([span(`${" ".repeat(ANSWER_INDENT)}${text}`, key)], width, ANSWER_INDENT);
}

function questionRows(one: SideQuestion, open: boolean, focused: boolean, width: number, options: GlyphOptions): Line[] {
  const { key, word } = STATES[one.state];
  // Open, the answer under the question says how it stands.
  const state = open ? [] : [span(` ${stateGlyph(key, options)} ${word}`, key)];
  const rows = wrapLine([span(safe(one.question).replace(/\s+/gu, " "), "bold"), ...state], Math.max(1, width - 2));
  return rows.map((row, index) => ({ spans: [rowLead(focused && index === 0), ...row.spans] }));
}

export function btwBody(asked: readonly SideQuestion[], width: number, options: GlyphOptions & { list?: ViewerList } = {}): { lines: Line[]; items: ViewerItem[] } {
  if (asked.length === 0) return { lines: wrapLine([span(BTW_EMPTY, "dim")], width), items: [] };
  const lines: Line[] = [...wrapLine([span(BTW_NOTE, "dim")], width), blank()];
  const cursor = listCursor(options.list, asked.length);
  const items = asked.map((one, index): ViewerItem => {
    const key = String(one.id);
    const open = rowOpen(options.list, key, index === 0);
    const at = lines.length;
    lines.push(...questionRows(one, open, index === cursor, width, options));
    if (open) lines.push(...answerRows(one, width, options));
    return { key, at, end: lines.length, open };
  });
  return { lines, items };
}
