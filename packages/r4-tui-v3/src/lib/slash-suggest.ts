/**
 * "Did you mean" for a slash command name that does not exist (UX review
 * 2026-12-30, decision D2): a name that is not an exact command is never
 * run as its nearest match. The near names are offered and the typed text
 * stays with the user.
 *
 * Pure: the callers pass the catalog rows.
 */

export interface NamedCommand {
  name: string;
  aliases?: string[];
  hidden?: boolean;
  subcommands?: string[];
}

const MAX_SUGGESTIONS = 3;

/** A name short enough to begin many unrelated words ("h", "q", "kb"):
 * "hasownproperty" is not a near miss of the alias "h". */
const MIN_PREFIX_NAME = 3;

/** Common words for a thing this console names otherwise, mapped to the
 * commands that do it. Only commands the catalog has are offered. */
const SYNONYMS: ReadonlyMap<string, readonly string[]> = new Map([
  ["auth", ["login", "connect"]],
  ["signin", ["login", "connect"]],
  ["logon", ["login", "connect"]],
  ["commands", ["help"]],
  ["keys", ["help"]],
]);

/** Optimal-string-alignment distance: one swap of two neighbours counts 1
 * ("hlep" → "help"), as do one insert, delete or replace. */
export function editDistance(a: string, b: string): number {
  let prev2: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row.push(cellDistance(a, b, i, j, prev, prev2, row));
    }
    prev2 = prev;
    prev = row;
  }
  return prev[b.length]!;
}

function cellDistance(a: string, b: string, i: number, j: number, prev: number[], prev2: number[], row: number[]): number {
  const cost = a[i - 1] === b[j - 1] ? 0 : 1;
  const best = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + cost);
  const swapped = i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1];
  return swapped ? Math.min(best, prev2[j - 2]! + 1) : best;
}

/** How far `typed` is from `name`; Infinity when it is not a near miss.
 * A name the typed text begins is near at any length; so is a name of three
 * or more letters that begins the typed text. */
function nearness(typed: string, name: string): number {
  const begins = name.startsWith(typed) || (name.length >= MIN_PREFIX_NAME && typed.startsWith(name));
  if (begins) return Math.abs(name.length - typed.length) / 10;
  const allowed = typed.length <= 3 ? 1 : 2;
  const distance = editDistance(typed, name);
  return distance <= allowed ? distance : Number.POSITIVE_INFINITY;
}

/** The command a row is offered as: its own name, whichever of its names
 * (name, aliases) is nearest to the typed text. */
function rowNearness(typed: string, row: NamedCommand): number {
  const names = [row.name, ...(row.aliases ?? [])].map((n) => n.toLowerCase());
  return Math.min(...names.map((n) => nearness(typed, n)));
}

/** The listed command a name or alias names exactly. */
function rowNamed(name: string, rows: readonly NamedCommand[]): NamedCommand | undefined {
  return rows.find((row) => row.name.toLowerCase() === name || (row.aliases ?? []).some((a) => a.toLowerCase() === name));
}

/** The commands a common word stands for ("auth" → login), those listed. */
function synonymCommands(needle: string, rows: readonly NamedCommand[]): string[] {
  return (SYNONYMS.get(needle) ?? []).flatMap((name) => rowNamed(name, rows)?.name ?? []);
}

/** Command names near the typed one, nearest first; `close` keeps those
 * one edit away or a prefix, `!close` the looser ones (two edits). */
function nearNames(needle: string, rows: readonly NamedCommand[], close: boolean): string[] {
  return rows
    .map((row) => ({ name: row.name, score: rowNearness(needle, row) }))
    .filter((hit) => Number.isFinite(hit.score) && hit.score < 2 === close)
    .sort((x, y) => x.score - y.score || x.name.localeCompare(y.name))
    .map((hit) => hit.name);
}

/** "sessions new", "tab new": the typed word is a sub-command of these. */
function subCommandLines(needle: string, rows: readonly NamedCommand[]): string[] {
  return rows
    .filter((row) => (row.subcommands ?? []).some((sub) => sub.toLowerCase() === needle))
    .map((row) => `${row.name} ${needle}`);
}

/**
 * Up to three commands near `typed` (no leading slash), nearest first: the
 * commands a common word stands for, the names one slip away, the commands
 * that take the word as a sub-command ("new" → "sessions new"), then the
 * names two slips away.
 */
export function nearestCommands(typed: string, entries: readonly NamedCommand[]): string[] {
  const needle = typed.trim().replace(/^\//, "").toLowerCase();
  if (!needle) return [];
  const rows = entries.filter((row) => row.hidden !== true);
  const found = [
    ...synonymCommands(needle, rows),
    ...nearNames(needle, rows, true),
    ...subCommandLines(needle, rows),
    ...nearNames(needle, rows, false),
  ];
  return [...new Set(found)].slice(0, MAX_SUGGESTIONS);
}

/** "/help, /health" for the near names; "" when there is none. */
export function didYouMean(near: readonly string[]): string {
  return near.length ? `Did you mean ${near.map((n) => `/${n}`).join(", ")}?` : "";
}

/** A command name that does not exist, with the near names when there are
 * any. (The first words are pinned by the next shell's tests: one wording.) */
export function unknownCommandMessage(typed: string, near: readonly string[]): string {
  const name = typed.trim().replace(/^\//, "");
  const next = didYouMean(near);
  return next ? `Unknown slash command: /${name}. ${next}` : `Unknown slash command: /${name}`;
}

/** The same message with a next step in every case: where nothing is near,
 * /help is the place to look. */
export function withHelpPointer(message: string): string {
  return message.endsWith("?") ? message : `${message}. /help lists the commands.`;
}

/**
 * A command that exists but did nothing with these words ("/endpoint stop
 * fx-ep-1"): say which part was not understood and what the command takes.
 */
export function notUnderstoodMessage(line: string, subcommands: readonly string[] = []): string {
  const words = line.trim().replace(/^\//, "").split(/\s+/).filter(Boolean);
  const name = words[0] ?? "";
  const rest = words.slice(1).join(" ");
  if (!rest) return `/${name} did nothing here. /help lists the commands.`;
  const takes = subcommands.length
    ? `/${name} takes: ${subcommands.join(" · ")}.`
    : `/help lists what /${name} takes.`;
  return `/${name} does not know "${rest}". ${takes}`;
}
