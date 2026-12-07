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

/** `@file` rows the popup may hold; slash rows are all kept (the renderer
 * shows a window of them and counts them, as the classic palette did). */
export const POPUP_LIMIT = 24;

/** A draft the slash completion applies to: one line starting with `/`. */
export function isSlashDraft(text: string): boolean {
  return text.startsWith("/") && !text.includes("\n");
}

/** `/TeamUp   list ` → `teamup list` (the form suggestion names have). */
export function slashKey(line: string): string {
  return line.trim().replace(/^\//, "").trim().split(/\s+/).join(" ").toLowerCase();
}

/** `/models ` (an exact command, then a space): its argument is being typed. */
const COMMAND_THEN_SPACE = /^\/(\S+)\s/u;

/** The slash rows of a draft. Once an exact command has a space after it,
 * only its subcommand rows (`/project list`) stay: fuzzy rows for an
 * argument would only be in the way (`/login ` listed `/connect`). */
function slashRows(text: string, slash: SlashPort): SlashSuggestion[] {
  const rows = slash.suggest(text);
  const typed = COMMAND_THEN_SPACE.exec(text)?.[1];
  if (typed === undefined || !slash.isExact(typed)) return rows;
  const head = `${typed.toLowerCase()} `;
  return rows.filter((row) => row.name.toLowerCase().startsWith(head));
}

function slashPopup(text: string, slash: SlashPort): ComposerPopup | null {
  const rows = slashRows(text, slash);
  if (rows.length === 0) return null;
  return {
    kind: "slash",
    rows: rows.map((row) => ({ label: `/${row.name}`, detail: row.help, needsArgs: row.needsArgs })),
    index: 0,
    total: rows.length,
  };
}

function mentionPopup(text: string, mentions: MentionPort): ComposerPopup | null {
  const found = text.includes("@") ? extractMentionQuery(text) : null;
  if (!found) return null;
  const rows = mentions.rank(found.query).slice(0, POPUP_LIMIT);
  if (rows.length === 0) return null;
  return { kind: "mention", rows: rows.map((row) => ({ label: `@${row.path}`, detail: "" })), index: 0, total: rows.length };
}

/** The argument hint of a slash draft (the frozen `argHintLineForInput`
 * through the port); null for any other draft. */
export function slashHint(text: string, popup: ComposerPopup | null, slash: SlashPort): string | null {
  if (!isSlashDraft(text) || !slash.hint) return null;
  return slash.hint(text, popup?.kind === "slash" ? popup.rows.length : 0);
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

/** The highlighted row counts only when its name (or an alias) continues
 * what was typed: `/teamup li` → `teamup list`, `/mo` → `models`; never a
 * fuzzy row for a typo (`/hlep` ran `/sweep` until 2026-12-04) or for
 * `/login <token>`. */
function continues(key: string, row: SlashSuggestion): boolean {
  return [row.name, ...(row.aliases ?? [])].some((name) => name.toLowerCase().startsWith(key));
}

/** The row Enter runs instead of the typed line: the highlighted one, if
 * the user moved to it or it continues what was typed. */
function pickedRow(key: string, rows: SlashSuggestion[], selected: number, chosen: boolean): SlashSuggestion | undefined {
  const row = rows[selected];
  return row && (chosen || continues(key, row)) ? row : undefined;
}

/** What Enter does with a slash draft. `chosen`: the user moved the
 * highlight (Up, Down, PgUp, PgDn, Home, End), so the highlighted row is
 * what they want. A command that only asks for arguments is completed into
 * the draft (`/login` → `/login `) instead of running bare. */
export function slashEnter(line: string, selected: number, slash: SlashPort, chosen = false): SlashEnter {
  const typed = line.trim();
  const key = slashKey(typed);
  const rows = slashRows(typed, slash);
  const exact = rows.find((row) => row.name.toLowerCase() === key);
  if (exact?.needsArgs) return { complete: `/${exact.name} ` };
  if (typedWins(key, rows, slash)) return { run: typed };
  const row = pickedRow(key, rows, selected, chosen);
  if (!row) return { run: typed };
  return row.needsArgs ? { complete: `/${row.name} ` } : { run: `/${row.name}` };
}

/** Tab on a slash row: the row's command, ready for its arguments. */
export function slashCompletion(line: string, selected: number, slash: SlashPort): string | null {
  const row = slashRows(line.trim(), slash)[selected];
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
