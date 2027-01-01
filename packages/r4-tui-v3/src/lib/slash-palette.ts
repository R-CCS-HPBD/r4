/**
 * D2: fold slash verbs into the command palette.
 * slash.ts ⇄ commands/index.ts have an import cycle, so the merge happens
 * palette-side through this pure builder (deps injected for tests).
 */

import type { Command } from "../types";
import { canonicalizeSlashAlias, needsArgPrompt, type SlashCommandEntry } from "../commands/slash";
import { MANIFEST_ROWS, rowNames } from "../commands/catalog-manifest";
import { didYouMean, nearestCommands } from "./slash-suggest";
import { truncate } from "./text";

export interface SlashPaletteDeps {
  dispatch: (line: string) => Promise<unknown> | void;
  insertDraft: (text: string) => void;
}

/** Slash verbs that open the palette itself: inside the palette such a row
 * does nothing a user can see (UX review 2026-12-30, tui-next-rubric-08:
 * "the first rows are the palette itself"). The verb still runs when it is
 * typed. */
const PALETTE_OWN_ROWS: ReadonlySet<string> = new Set(["palette"]);

/**
 * Map slash verbs to palette commands.
 * takesArgs verbs seed the composer draft (`/name `) instead of running
 * arg-less; hidden verbs are dropped unless includeHidden is set.
 */
export function buildSlashPaletteCommands(
  entries: SlashCommandEntry[],
  deps: SlashPaletteDeps,
  options?: { includeHidden?: boolean },
): Command[] {
  return entries
    .filter((entry) => options?.includeHidden === true || entry.hidden !== true)
    .filter((entry) => !PALETTE_OWN_ROWS.has(entry.name))
    .map((entry) => ({
      id: `slash:${entry.name}`,
      namespace: `slash/${entry.category}`,
      title: `/${entry.name}${entry.takesArgs ? " …" : ""} — ${entry.help}`,
      run: () => {
        // Same bare-dispatch grammar as the slash bar: takesArgs alone must NOT
        // trap Enter into a draft fill — picker parents (/theme, /endpoint)
        // declare subcommands and run bare with ONE Enter (the 2-Enter report).
        if (needsArgPrompt(entry, "")) {
          deps.insertDraft(`/${entry.name} `);
          return;
        }
        void deps.dispatch(`/${entry.name}`);
      },
    }));
}

/** Palette query convention: a leading `!` reveals hidden entries. */
export function paletteQueryMode(query: string): { includeHidden: boolean; search: string } {
  if (query.startsWith("!")) {
    return { includeHidden: true, search: query.slice(1).trim() };
  }
  return { includeHidden: false, search: query.trim() };
}

/**
 * When the palette query already carries the command AND its args
 * ("mode chat", "sessions resume abc123"), return the full slash line to
 * dispatch VERBATIM — the args must not be dropped by walking the selected
 * row's no-arg run(). Returns null when the query matches the name only.
 */
export function paletteTypedLine(query: string, commandName: string): string | null {
  const typed = query.trim().replace(/^\//, "").trim();
  if (!typed) return null;
  const parts = typed.split(/\s+/);
  if (parts[0] !== commandName || parts.length < 2) return null;
  // Normalize runs of whitespace (parsers split on \s+ anyway, and the
  // status/turn lines look sloppy otherwise).
  return `/${parts.join(" ")}`;
}

/**
 * Verbatim dispatch for a query that already IS a full slash line with
 * args ("login eyJ…", "/source add http://…") — resolved against the whole
 * catalog (name or alias), NOT the selected row.
 *
 * Needed because arg payloads routinely kill fuzzy matching: a pasted JWT
 * leaves zero matching rows, so Enter had nothing to run and the token was
 * never recognised as a command (user report 2026-09-11). When this hits,
 * the args pass through untouched.
 */
export function paletteDirectLine(
  query: string,
  entries: SlashCommandEntry[],
): string | null {
  const typed = query.trim().replace(/^\//, "").trim();
  if (!typed) return null;
  const parts = typed.split(/\s+/);
  if (parts.length < 2) return null;
  const name = parts[0]!.toLowerCase();
  const rest = parts.slice(1).join(" ");
  // Local-row aliases whose canonical form also rewrites the args
  // (`resume <id>` → `/sessions resume <id>`), not just the name.
  const canon = canonicalizeSlashAlias({ name, args: rest }, "");
  if (canon.parsed.name !== name) return canon.line;
  const hit = catalogEntryFor(name, entries);
  if (hit) return `/${hit.name} ${rest}`;
  return manifestKnows(name) ? `/${name} ${rest}` : null;
}

/** The catalog row a typed name or alias names exactly, if any. */
function catalogEntryFor(name: string, entries: SlashCommandEntry[]): SlashCommandEntry | undefined {
  return entries.find(
    (e) =>
      e.name.toLowerCase() === name ||
      (e.aliases ?? []).some((a) => a.toLowerCase() === name),
  );
}

/** True when the manifest owns `name` — this covers the row-less commands
 * (slashRow false: /undo, /compact, /session, /graph, /workflow), which
 * have real handlers but no catalog row, so a fuzzy row walk never finds
 * them (stabilization 2026-10-21: typed /undo ran /bg, /graph ran /lineage). */
function manifestKnows(name: string): boolean {
  return MANIFEST_ROWS.some((row) => rowNames(row).includes(name));
}

/** What Enter in the palette does: dispatch a slash line, run a row, or
 * refuse and offer the near names (`suggest`; nothing runs). */
export type PaletteEnter = { line: string } | { id: string } | { suggest: string[]; typed: string } | null;

export interface PaletteEnterOptions {
  /** The palette was opened by typing "/" (or with a seed): the query is a
   * command being typed, not a search. */
  slash?: boolean;
  /** The highlight was moved with a navigation key since the last edit. */
  moved?: boolean;
}

/**
 * Enter in the palette runs exactly what is typed or highlighted (UX review
 * 2026-12-30, decision D2; tui-classic-rubric-04, -21):
 *  - a row the user moved to with the arrows always runs, whatever the text;
 *  - an exact command name runs as typed (its own row when listed, else the
 *    verbatim line: /undo, /graph and other row-less commands);
 *  - a "/" query that is no exact command runs NOTHING: the near names are
 *    offered (`suggest`). "/new" used to run /fork, "/hlep" opened help;
 *  - a search (Ctrl+P) runs the highlighted row: "Workflow builder" opens
 *    that pane, it is not sent as "/workflow builder". With no row left, a
 *    full line with args still goes out verbatim (a pasted "login eyJ…").
 */
export function paletteEnterAction(
  query: string,
  entries: SlashCommandEntry[],
  rowIds: readonly string[],
  selectedId: string | undefined,
  options: PaletteEnterOptions = {},
): PaletteEnter {
  if (options.moved && selectedId) return { id: selectedId };
  const search = paletteQueryMode(query).search;
  const exact = paletteExactName(search, entries);
  if (exact) return rowIds.includes(`slash:${exact}`) ? { id: `slash:${exact}` } : { line: `/${exact}` };
  const typed = search.replace(/^\//, "").trim();
  if (options.slash || search.startsWith("/")) return slashEnter(typed, entries, selectedId);
  return searchEnter(typed, entries, selectedId);
}

/** A command being typed: the full line when its first word is a command,
 * the highlighted row for an empty query, else nothing but the near names. */
function slashEnter(typed: string, entries: SlashCommandEntry[], selectedId: string | undefined): PaletteEnter {
  const direct = paletteDirectLine(typed, entries);
  if (direct) return { line: direct };
  if (!typed) return selectedId ? { id: selectedId } : null;
  return { suggest: nearestCommands(typed.split(/\s+/)[0]!, entries), typed };
}

/** A search: the highlighted row; with no row, the typed line if it is one. */
function searchEnter(typed: string, entries: SlashCommandEntry[], selectedId: string | undefined): PaletteEnter {
  if (selectedId) return { id: selectedId };
  const direct = paletteDirectLine(typed, entries);
  if (direct) return { line: direct };
  return typed ? { suggest: nearestCommands(typed.split(/\s+/)[0]!, entries), typed } : null;
}

/** The row an exact bare query names, so the list can show it first: the
 * highlight and what Enter runs are then the same row. */
export function paletteExactRowId(query: string, entries: SlashCommandEntry[]): string | null {
  const exact = paletteExactName(paletteQueryMode(query).search, entries);
  return exact ? `slash:${exact}` : null;
}

/** Rows with the exact command's row first (stable otherwise). */
export function exactRowFirst<T extends { id: string }>(rows: T[], exactId: string | null): T[] {
  const at = exactId ? rows.findIndex((row) => row.id === exactId) : -1;
  if (at <= 0) return rows;
  return [rows[at]!, ...rows.slice(0, at), ...rows.slice(at + 1)];
}

/** The command name a Tab completes to: the nearest name when Enter was
 * going to run nothing, else the highlighted slash row's. */
export function paletteCompletion(selectedId: string | undefined, action: PaletteEnter = null): string | null {
  if (action && "suggest" in action) return action.suggest[0] ?? null;
  return selectedId?.startsWith("slash:") ? selectedId.slice(6) : null;
}

/** True while no row is highlighted: Enter would run the typed line, or
 * nothing (no such command), and the arrows have not picked a row. A mark
 * on a row Enter will not run is a false promise ("/undo" showed "▸ /bg"). */
export function paletteHighlightOff(action: PaletteEnter): boolean {
  return Boolean(action && !("id" in action));
}

export interface PaletteFooterInput {
  action: PaletteEnter;
  /** "1–17 of 33" for the listed rows; "" when none. */
  range: string;
  /** Columns the footer row has. */
  width: number;
  /** Enter was pressed and ran nothing: the line starts with ✗. */
  refused?: boolean;
}

/** Footers for a highlighted row, longest first. */
function rowVariants(range: string): string[] {
  const at = range ? `${range} · ` : "";
  return [
    `${at}↑↓ scroll · PgUp/PgDn · Home/End · Enter runs the ▸ row · Esc close`,
    `${at}↑↓ scroll · PgUp/PgDn · Enter runs the ▸ row · Esc close`,
    `${at}↑↓ · Enter runs the ▸ row · Esc close`,
    `${at}↑↓ · Enter runs ▸ · Esc`,
    `${at}↑↓ Enter Esc`,
    "↑↓ Enter Esc",
  ];
}

/** How a typed line is named, fullest first: the whole line, its first two
 * words, the command alone. */
function lineLabels(line: string): string[] {
  const words = line.trim().split(/\s+/);
  return [...new Set([words.join(" "), words.slice(0, 2).join(" "), words[0]!])];
}

/** Footers for a typed line Enter will send, longest first. What Enter runs
 * outlives the range and the other keys: at no width does the footer stop
 * saying it (no row is marked, so nothing else says it). The line is named
 * as fully as the row allows; the keys then take the room that is left. */
function lineVariants(line: string, range: string, width: number): string[] {
  const at = range ? `${range} · ` : "";
  const labels = lineLabels(line).map((label) => `Enter runs ${label}`);
  const runs = labels.find((text) => text.length <= width) ?? labels[labels.length - 1]!;
  return [
    `${at}↑↓ scroll · PgUp/PgDn · Home/End · ${runs} · Esc close`,
    `${at}↑↓ scroll · PgUp/PgDn · ${runs} · Esc close`,
    `${at}↑↓ · ${runs} · Esc close`,
    `${at}↑↓ · ${runs} · Esc`,
    `↑↓ · ${runs} · Esc`,
    `${runs} · Esc`,
    truncate(runs, width),
  ];
}

/** The notice shown instead of the keys line when Enter would run nothing.
 * Tab takes the nearest name; the arrows pick a listed row. The last
 * variant always fits: the name is cut, the keys never are. */
function suggestVariants(action: { suggest: string[]; typed: string }, range: string, width: number): string[] {
  const name = `/${action.typed.split(/\s+/)[0]}`;
  const first = action.suggest[0];
  const pick = range ? "↑↓ pick a row" : "edit the name";
  const keys = range ? "↑↓" : "edit";
  const short = [first ? "Tab" : "", range ? "↑↓" : "", "Esc"].filter(Boolean).join(" ");
  const room = width - short.length - " · ".length - "No ".length;
  const fitted = room >= 4 ? `No ${truncate(name, room)} · ${short}` : short;
  if (!first) {
    return [`No command ${name}. ${pick} · Esc close`, `No command ${name} · ${keys} · Esc`, `No ${name} · ${keys} · Esc`, fitted];
  }
  const near = didYouMean(action.suggest);
  return [
    `No command ${name}. ${near} Tab: /${first} · ${pick} · Esc close`,
    `No command ${name}. ${near} Tab: /${first} · ${keys} · Esc`,
    `No command ${name}. ${near} Tab · ${keys} · Esc`,
    `No ${name} · Tab: /${first} · ${keys} · Esc`,
    `No ${name} · Tab ${keys} Esc`,
    fitted,
  ];
}

/** Candidate footers, longest first; the first that fits is shown, so a
 * narrow card drops words, never the keys (decision D7). */
function footerVariants(action: NonNullable<PaletteEnter>, range: string, width: number): string[] {
  if ("suggest" in action) return suggestVariants(action, range, width);
  if ("line" in action) return lineVariants(action.line, range, width);
  return rowVariants(range);
}

/** The palette's footer: it says what Enter will do with the current text
 * and highlight, so "Enter run" is never a promise about another row. */
export function paletteFooter(input: PaletteFooterInput): string {
  if (!input.action) return "";
  // The ✗ belongs to the notice: once the arrows pick a row it is gone.
  const mark = input.refused && "suggest" in input.action ? "✗ " : "";
  const width = input.width - mark.length;
  const variants = footerVariants(input.action, input.range, width);
  const line = variants.find((candidate) => candidate.length <= width) ?? variants[variants.length - 1]!;
  return `${mark}${line}`;
}

/** A bare query that names a slash command exactly (row name, alias or a
 * manifest command): the catalog row's name, else the typed name. */
function paletteExactName(query: string, entries: SlashCommandEntry[]): string | null {
  const name = query.trim().replace(/^\//, "").trim().toLowerCase();
  if (!name || /\s/.test(name)) return null;
  const hit = catalogEntryFor(name, entries);
  if (hit) return hit.name;
  return manifestKnows(name) ? name : null;
}
