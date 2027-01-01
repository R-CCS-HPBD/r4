/**
 * The order of the slash rows and the nearest command to a mistyped one
 * (pure; 2026-12-30, UX review findings persona-17, rubric-09, rubric-10).
 *
 * The frozen filter (`commands/slash.ts`) lists the catalog alphabetically
 * for a bare `/` and in fuzzy order for a typed word. Here:
 * - bare `/`: what a researcher needs first (`FIRST_ACTIONS`, in that
 *   order), then the rest by name, then the operator rows;
 * - a typed word: the command of that name, the names that start with it
 *   (the shorter first: `/statu` lists `/status` before `/statusline`), the
 *   rows with an alias that starts with it, the nearest name by spelling,
 *   then the fuzzy rest as the filter gave it.
 */

/** The first rows of a bare `/`, with what each does in a researcher's words. */
export const FIRST_ACTIONS: ReadonlyArray<readonly [name: string, words: string]> = [
  ["run", "start a workflow: pick one, fill in its form"],
  ["workflows", "the workflows you can run; enter on one shows what it does"],
  ["tasks", "what is running and what has run (^T)"],
  ["compute", "where work runs: endpoints and jobs"],
  ["library", "skills and tools the agent can use"],
  ["status", "sign-in, project, model and what is connected"],
  ["help", "keys and commands (? or F1)"],
  ["tour", "a guided first walk through R4"],
];

const FIRST_WORDS: ReadonlyMap<string, string> = new Map(FIRST_ACTIONS);
const FIRST_RANK: ReadonlyMap<string, number> = new Map(FIRST_ACTIONS.map(([name], index) => [name, index]));

/** What a first-action row says; undefined for any other command. */
export function firstActionWords(name: string): string | undefined {
  return FIRST_WORDS.get(name.toLowerCase());
}

/** Navigation verbs shell2 answers itself (`commands/routes.ts`) that the
 * catalog may have no row for: they are listed like any command. */
export const ROUTE_ROWS: readonly string[] = ["run", "library", "compute", "status", "new", "undo", "quit"];

/** Rows of an operator or a platform developer: last in the bare list. */
export const OPERATOR_ROWS: ReadonlySet<string> = new Set([
  "acquisition",
  "admin",
  "artifact",
  "bucket",
  "checkpoint",
  "circles",
  "decision-model",
  "evidence",
  "governance",
  "grants",
  "provenance",
  "quota",
  "rag",
  "sandbox",
  "search-server",
  "traces",
  "usage",
  "venue",
  "worktree",
]);

/** The part of a row the order reads. */
export interface OrderedRow {
  name: string;
  aliases?: readonly string[];
}

/** 0 a first action (by its place), 1 any other command, 2 an operator row. */
function bareGroup(name: string): number {
  if (FIRST_RANK.has(name)) return 0;
  return OPERATOR_ROWS.has(name) ? 2 : 1;
}

function bareOrder<T extends OrderedRow>(rows: readonly T[]): T[] {
  const place = (row: T): number => FIRST_RANK.get(row.name) ?? 0;
  return [...rows].sort((a, b) => bareGroup(a.name) - bareGroup(b.name) || place(a) - place(b) || a.name.localeCompare(b.name));
}

function named(row: OrderedRow, name: string | undefined): boolean {
  return name !== undefined && (row.name === name || (row.aliases ?? []).includes(name));
}

/** How well a row answers the typed word (see the file's head). */
function typedRank(row: OrderedRow, typed: string, nearest: string | undefined): number {
  const name = row.name.toLowerCase();
  if (name === typed) return 0;
  if (name.startsWith(typed)) return 1;
  if ((row.aliases ?? []).some((alias) => alias.toLowerCase().startsWith(typed))) return 2;
  return named(row, nearest) ? 3 : 4;
}

/** The rows in the order they are shown. `typed`: the draft without its
 * slash, lower case; `nearest`: the name `nearestName` gave for it. Sub
 * rows (`/project st`) keep the filter's order. */
export function orderRows<T extends OrderedRow>(typed: string, rows: readonly T[], nearest?: string): T[] {
  if (typed === "") return bareOrder(rows);
  if (/\s/u.test(typed)) return [...rows];
  const ranked = rows.map((row, index) => ({ row, index, rank: typedRank(row, typed, nearest) }));
  const length = (one: { row: T; rank: number }): number => (one.rank === 1 ? one.row.name.length : 0);
  return ranked.sort((a, b) => a.rank - b.rank || length(a) - length(b) || a.index - b.index).map((one) => one.row);
}

function distanceCell(a: string, b: string, i: number, j: number, rows: readonly [number[], number[], number[]]): number {
  const [before, above, row] = rows;
  const cost = a[i - 1] === b[j - 1] ? 0 : 1;
  const best = Math.min((above[j] as number) + 1, (row[j - 1] as number) + 1, (above[j - 1] as number) + cost);
  const swapped = i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1];
  return swapped ? Math.min(best, (before[j - 2] as number) + 1) : best;
}

/** Edits between two words: a letter added, dropped or changed, or two
 * neighbours swapped (`hlep` → `help` is one). */
export function editDistance(a: string, b: string): number {
  let before: number[] = [];
  let above = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= b.length; j += 1) row.push(distanceCell(a, b, i, j, [before, above, row]));
    before = above;
    above = row;
  }
  return above[b.length] as number;
}

/** Words people type for a command that has another name. */
const OTHER_WORDS: ReadonlyMap<string, string> = new Map([
  ["auth", "login"],
  ["authenticate", "login"],
  ["signin", "login"],
  ["sign-in", "login"],
  ["jobs", "tasks"],
]);

/** The name fewest edits from `word`, at most `limit` away, the first of
 * `names` on a tie. Names of one or two letters (aliases: `/h`, `/q`) are
 * passed over. */
function closest(word: string, names: readonly string[], limit: number): string | undefined {
  let best: { name: string; edits: number } | undefined;
  for (const name of names) {
    if (name.length <= 2) continue;
    const edits = editDistance(word, name.toLowerCase());
    if (edits < (best?.edits ?? limit + 1)) best = { name, edits };
  }
  return best?.name;
}

/** The command a mistyped word most likely meant: at most two edits away
 * (one for a word of three letters or fewer), the first of `names` on a
 * tie; undefined when none is that near. A name of one or two letters (an
 * alias: `/h`, `/q`) is never the suggestion and a single letter gets none:
 * one edit from `x` is every such alias (2026-12-31: `/x` said `did you
 * mean /h?`). */
export function nearestName(typed: string, names: readonly string[]): string | undefined {
  const word = typed.toLowerCase();
  const other = OTHER_WORDS.get(word);
  if (other !== undefined && names.includes(other)) return other;
  if (word.length < 2) return undefined;
  return closest(word, names, word.length <= 3 ? 1 : 2);
}

/** The shortest of `names` that starts with the typed word (two letters or
 * more), the first on a tie: `sess` → `sessions`. */
export function startsName(typed: string, names: readonly string[]): string | undefined {
  const word = typed.toLowerCase();
  if (word.length < 2) return undefined;
  let best: string | undefined;
  for (const name of names) {
    if (name.toLowerCase().startsWith(word) && (best === undefined || name.length < best.length)) best = name;
  }
  return best;
}

/** What Enter says of a name that is no command (the failure mark is the
 * caller's). `tab`: Tab completes the suggestion in the composer. */
export function unknownCommandText(name: string, nearest: string | undefined, tab = false): string {
  if (nearest === undefined) return `no command /${name} · / lists the commands, /help explains them`;
  return `no command /${name} · did you mean /${nearest}?${tab ? " tab completes it" : ""}`;
}
