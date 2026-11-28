/**
 * Inline completion for the composer (pure): the slash rows, the `@file`
 * rows, and what Enter runs on a slash draft.
 *
 * Enter rule (plan §2.7): an exactly typed command wins over the
 * highlighted completion. `/mode` runs `/mode` even while `/models` is
 * highlighted, and a full line (`/teamup list`, `/login <token>`) is
 * dispatched as typed.
 */

import { extractMentionQuery } from "../../lib/mention-query";
import type { ComposerPopup, MentionPort, SlashPort, SlashSuggestion } from "./types";

/** Rows the popup may hold; the renderer shows a window of them. */
export const POPUP_LIMIT = 24;

/** A draft the slash completion applies to: one line starting with `/`. */
export function isSlashDraft(text: string): boolean {
  return text.startsWith("/") && !text.includes("\n");
}

/** `/TeamUp   list ` → `teamup list` (the form suggestion names have). */
export function slashKey(line: string): string {
  return line.trim().replace(/^\//, "").trim().split(/\s+/).join(" ").toLowerCase();
}

function slashPopup(text: string, slash: SlashPort): ComposerPopup | null {
  const rows = slash.suggest(text).slice(0, POPUP_LIMIT);
  if (rows.length === 0) return null;
  return {
    kind: "slash",
    rows: rows.map((row) => ({ label: `/${row.name}`, detail: row.help })),
    index: 0,
  };
}

function mentionPopup(text: string, mentions: MentionPort): ComposerPopup | null {
  const found = text.includes("@") ? extractMentionQuery(text) : null;
  if (!found) return null;
  const rows = mentions.rank(found.query).slice(0, POPUP_LIMIT);
  if (rows.length === 0) return null;
  return { kind: "mention", rows: rows.map((row) => ({ label: `@${row.path}`, detail: "" })), index: 0 };
}

/** The popup for a draft: slash rows, else `@file` rows, else none. A
 * `!command` draft has neither. */
export function popupFor(text: string, ports: { slash: SlashPort; mentions: MentionPort }): ComposerPopup | null {
  if (text.startsWith("!")) return null;
  if (isSlashDraft(text)) return slashPopup(text, ports.slash);
  return mentionPopup(text, ports.mentions);
}

/** What Enter does with a slash draft. */
export type SlashEnter = { run: string } | { complete: string };

function typedWins(key: string, rows: SlashSuggestion[], slash: SlashPort): boolean {
  if (rows.some((row) => row.name.toLowerCase() === key)) return true;
  return !key.includes(" ") && slash.isExact(key);
}

/** The highlighted row counts only when it continues what was typed once
 * the line has arguments: `/teamup li` → `teamup list`, never a fuzzy row
 * for `/login <token>`. */
function continues(key: string, row: SlashSuggestion): boolean {
  return !key.includes(" ") || row.name.toLowerCase().startsWith(key);
}

export function slashEnter(line: string, selected: number, slash: SlashPort): SlashEnter {
  const typed = line.trim();
  const key = slashKey(typed);
  const rows = slash.suggest(typed);
  if (typedWins(key, rows, slash)) return { run: typed };
  const row = rows[selected];
  if (!row || !continues(key, row)) return { run: typed };
  return row.needsArgs ? { complete: `/${row.name} ` } : { run: `/${row.name}` };
}

/** Tab on a slash row: the row's command, ready for its arguments. */
export function slashCompletion(line: string, selected: number, slash: SlashPort): string | null {
  const row = slash.suggest(line.trim())[selected];
  return row ? `/${row.name} ` : null;
}

/** Replace the `@query` at the end of the draft by the chosen path; the
 * `#L10-L20` range typed after the query stays. */
export function applyMention(text: string, path: string): { text: string; chip: string } | null {
  const found = extractMentionQuery(text);
  if (!found) return null;
  const chip = `@${path}${found.range}`;
  return { text: `${text.slice(0, found.start)}${chip} `, chip };
}
