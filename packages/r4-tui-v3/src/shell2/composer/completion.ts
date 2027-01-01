/**
 * Inline completion for the composer (pure): the slash rows, the `@file`
 * rows, and what Enter runs on a slash draft.
 *
 * Enter rule (plan §2.7): an exactly typed command wins over the
 * highlighted completion. `/mode` runs `/mode` even while `/models` is
 * highlighted, and a full line (`/teamup list`, `/login <token>`) is
 * dispatched as typed.
 *
 * 2026-12-30 (UX review, persona-17): a row is highlighted only when Enter
 * runs it. For a mistyped name (`/workflws`) the rows are near matches:
 * none is highlighted, Enter runs nothing and names the nearest command,
 * and the draft stays.
 *
 * 2026-12-31 (same finding, review of the fix): the first row is not
 * highlighted either when the typed word is a command of its own that the
 * row does not stand for (`/q` quits, `/quota` is only listed; `/session`
 * is not `/sessions`): the list says `Enter runs what is typed · ↑↓ choose
 * a row`. And a row the user moved to (Up, Down, PgUp, PgDn) runs on Enter
 * whatever was typed: `/mode` + Down + Enter is `/models`, which is the
 * highlighted row (it ran `/mode`). Without a move the typed command still
 * wins.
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
  const key = slashKey(text);
  const popup: ComposerPopup = {
    kind: "slash",
    rows: rows.map((row) => ({ label: `/${row.name}`, detail: row.help, needsArgs: row.needsArgs })),
    // The first row is highlighted only when Enter would run it.
    index: firstRuns(key, rows, slash) ? 0 : -1,
    total: rows.length,
  };
  if (popup.index < 0 && ONE_NAME.test(key) && !typedWins(key, rows, slash)) popup.mistyped = true;
  return popup;
}

/** `@picks.csv` and `data/raw/`: the file's name, then its directory
 * (audit G36, 2026-12-24; the classic popup's `(parentDir/)`). A file at
 * the top has no directory to name. */
export function mentionRow(path: string): { label: string; detail: string; path: string } {
  const cut = path.replace(/\/+$/u, "").lastIndexOf("/");
  return { label: `@${path.slice(cut + 1)}`, detail: cut < 0 ? "" : path.slice(0, cut + 1), path };
}

function mentionPopup(text: string, mentions: MentionPort): ComposerPopup | null {
  const found = text.includes("@") ? extractMentionQuery(text) : null;
  if (!found) return null;
  const ranked = mentions.rank(found.query);
  if (ranked.length === 0) return null;
  // `total` is every match, so the counter can say how many are not shown.
  return { kind: "mention", rows: ranked.slice(0, POPUP_LIMIT).map((row) => mentionRow(row.path)), index: 0, total: ranked.length };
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

/** What Enter does with a slash draft. `unknown`: the typed name is no
 * command and no row was chosen: nothing runs, the draft stays; `nearest`
 * is the command it most likely meant and `tab` whether Tab completes it. */
export type SlashEnter = { run: string } | { complete: string } | { unknown: string; nearest?: string; tab: boolean };

/** A draft that is one word which could be a command's name (never a
 * path: `/home/me/x.csv` is prose). */
const ONE_NAME = /^[a-z][\w-]*$/u;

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

/** Whether Enter runs the first row: it continues what was typed, and the
 * typed word is not a command of its own that the row does not stand for
 * (`/q` quits although `/quota` is listed first; `/session` is not
 * `/sessions`: until 2026-12-31 those rows were highlighted under
 * `Enter run`). */
function firstRuns(key: string, rows: SlashSuggestion[], slash: SlashPort): boolean {
  const first = rows[0];
  if (first === undefined || !continues(key, first)) return false;
  if (key === "" || !typedWins(key, rows, slash)) return true;
  return [first.name, ...(first.aliases ?? [])].some((name) => name.toLowerCase() === key);
}

/** The row Enter runs instead of the typed line: the highlighted one, if
 * the user moved to it or it continues what was typed. */
function pickedRow(key: string, rows: SlashSuggestion[], selected: number, chosen: boolean): SlashSuggestion | undefined {
  const row = rows[selected];
  return row && (chosen || continues(key, row)) ? row : undefined;
}

/** A mistyped name with near matches listed: what to say instead of
 * running it. Null: the line runs as typed (the port answers for it). */
function mistyped(key: string, rows: SlashSuggestion[], slash: SlashPort): SlashEnter | null {
  const first = rows[0];
  if (first === undefined || !ONE_NAME.test(key)) return null;
  const nearest = slash.nearest?.(key);
  if (nearest === undefined) return { unknown: key, tab: false };
  return { unknown: key, nearest, tab: [first.name, ...(first.aliases ?? [])].includes(nearest) };
}

function rowEnter(row: SlashSuggestion): SlashEnter {
  return row.needsArgs ? { complete: `/${row.name} ` } : { run: `/${row.name}` };
}

/** The typed line already has this row's command and words after it
 * (`/teamup run fit the picks` over the row `/teamup run …`): taking the
 * row would put only its name in the draft and drop those words
 * (2026-12-31, review of the fix: Down then Enter left `/teamup run `). */
function typedPast(key: string, row: SlashSuggestion): boolean {
  return key.startsWith(`${row.name.toLowerCase()} `);
}

/** A row the user moved to is what they want, whatever was typed (the
 * list says `↑↓ choose a row`; until 2026-12-31 a typed command won),
 * unless the line is that row's command with its arguments: then the line
 * runs, arguments and all. */
function movedEnter(typed: string, key: string, row: SlashSuggestion): SlashEnter {
  return typedPast(key, row) ? { run: typed } : rowEnter(row);
}

/** What Enter does with a slash draft. `chosen`: the user moved the
 * highlight (Up, Down, PgUp, PgDn, Home, End), so the highlighted row is
 * what they want. A command that only asks for arguments is completed into
 * the draft (`/login` → `/login `) instead of running bare. */
export function slashEnter(line: string, selected: number, slash: SlashPort, chosen = false): SlashEnter {
  const typed = line.trim();
  const key = slashKey(typed);
  const rows = slashRows(typed, slash);
  const moved = chosen ? rows[selected] : undefined;
  if (moved) return movedEnter(typed, key, moved);
  const exact = rows.find((row) => row.name.toLowerCase() === key);
  if (exact?.needsArgs && !exact.bareRuns) return { complete: `/${exact.name} ` };
  if (typedWins(key, rows, slash)) return { run: typed };
  const row = pickedRow(key, rows, selected, false);
  if (!row) return mistyped(key, rows, slash) ?? { run: typed };
  return rowEnter(row);
}

/** Tab on a slash row: the row's command, ready for its arguments. With no
 * row highlighted (near matches of a mistyped name), the first one. Null
 * (the draft stays) when the line already has that command and words
 * after it: completing would drop them. */
export function slashCompletion(line: string, selected: number, slash: SlashPort): string | null {
  const row = slashRows(line.trim(), slash)[Math.max(0, selected)];
  if (!row || typedPast(slashKey(line), row)) return null;
  return `/${row.name} `;
}

/** Replace the `@query` at the end of the draft by the chosen path; the
 * `#L10-L20` range typed after the query stays. */
export function applyMention(text: string, path: string): { text: string; chip: string } | null {
  const found = extractMentionQuery(text);
  if (!found) return null;
  const chip = `@${path}${found.range}`;
  return { text: `${text.slice(0, found.start)}${chip} `, chip };
}
