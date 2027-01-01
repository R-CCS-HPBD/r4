/**
 * The composer's slash port over the frozen `commands/slash.ts` (UI-D1:
 * shell2 calls it, never forks or edits it).
 *
 * `slash.ts` imports the classic store, so it is loaded only when the
 * adapter is first used: a composer given another `SlashPort` never pulls
 * it in. This adapter covers what the composer needs (rows, the exact-name
 * test, dispatch); the sinks for pane-open and notice calls belong to the
 * command lane (UX-S6c).
 */

import { type Route, VERB_ROUTES, resolveRoute, routeWords } from "../commands/routes";
import { ROUTE_ROWS, firstActionWords, nearestName, orderRows, startsName } from "./slash-order";
import type { SlashOutcome, SlashPort, SlashSuggestion } from "./types";

/** The part of a catalog row the adapter reads. */
export interface SlashEntryLike {
  name: string;
  help: string;
  takesArgs: boolean;
  aliases?: string[];
  subcommands?: string[];
  argsHint?: string;
  argsOptional?: boolean;
  hidden?: boolean;
  category?: string;
}

/** The functions of `commands/slash.ts` (and its manifest) the adapter calls. */
export interface SlashBackend {
  loadCatalog(): Promise<SlashEntryLike[]>;
  filter(catalog: SlashEntryLike[], query: string): SlashEntryLike[];
  exact(catalog: SlashEntryLike[], name: string): SlashEntryLike | undefined;
  needsArgs(entry: SlashEntryLike): boolean;
  /** A command the manifest owns without a catalog row (`/undo`, `/compact`). */
  manifestKnows(name: string): boolean;
  dispatch(line: string): Promise<SlashOutcome>;
  /** The frozen `argHintLineForInput` (read-only); absent: no hint. */
  argHint?(catalog: SlashEntryLike[], line: string, rows: number): string | null;
}

/** The frozen dispatcher and catalog, loaded on first use. */
export async function loadFrozenSlash(): Promise<SlashBackend> {
  const slash = await import("../../commands/slash");
  const manifest = await import("../../commands/catalog-manifest");
  type Catalog = Parameters<typeof slash.filterSlashCommands>[0];
  return {
    loadCatalog: () => slash.loadSlashCatalog(),
    filter: (catalog, query) => slash.filterSlashCommands(catalog as Catalog, query),
    exact: (catalog, name) => slash.exactCatalogEntry(catalog as Catalog, name),
    needsArgs: (entry) => slash.needsArgPrompt(entry, ""),
    manifestKnows: (name) => manifest.MANIFEST_ROWS.some((row) => manifest.rowNames(row).includes(name)),
    dispatch: (line) => slash.dispatchSlashCommand(line),
    argHint: (catalog, line, rows) => slash.argHintLineForInput(catalog as Catalog, line, rows),
  };
}

/** Route kinds whose row says where shell2 takes you, not the classic
 * pane text ("Open detail pane → tasks"). */
const ROUTED_HELP: ReadonlySet<Route["kind"]> = new Set(["page", "tasks", "sessions", "toast", "graph", "new-session"]);

/** Commands that ask for arguments and also mean something bare. The frozen
 * catalog says only `<question>` for `/btw`, so Enter on bare `/btw` never
 * reached the dispatcher (2026-12-25). */
const BARE_RUNS: ReadonlySet<string> = new Set(["btw"]);

/** Argument hints shell2 words itself. The frozen one for `/login` is 86
 * columns of two names for one token and was cut at 80 (`… onboarding
 * toke…`; UX review 2026-12-30, rubric-11). */
const OWN_HINTS: ReadonlyMap<string, string> = new Map([["login", "/login <token> — your login token; bare /login lists the ways to sign in"]]);

function ownHint(line: string): string | undefined {
  const name = /^\/([A-Za-z][\w-]*)/u.exec(line.trim())?.[1]?.toLowerCase() ?? "";
  return OWN_HINTS.get(name);
}

/** A row's text: a first action in a researcher's words (2026-12-30), where
 * shell2 goes for a navigation verb, else its help. */
function rowHelp(entry: SlashEntryLike, route: Route | null): string {
  const first = firstActionWords(entry.name);
  if (first !== undefined) return first;
  return route && ROUTED_HELP.has(route.kind) ? `→ ${routeWords(route)}` : entry.help;
}

/** The help page's and the palette's row of a navigation verb (review R9):
 * what it is for, or where shell2 takes you; undefined for a command the
 * frozen code runs. */
export function routedHelp(name: string): string | undefined {
  const route = resolveRoute(`/${name}`);
  if (route === null) return undefined;
  const first = firstActionWords(name);
  if (first !== undefined) return first;
  return ROUTED_HELP.has(route.kind) ? `→ ${routeWords(route)}` : undefined;
}

function hasName(entry: SlashEntryLike, name: string): boolean {
  return entry.name === name || (entry.aliases ?? []).includes(name);
}

/** The catalog with a row for each navigation verb it has none for
 * (`/run`, `/status`, `/library` are shell2's own: 2026-12-30, typing
 * `/statu` listed `/statusline` and never `/status`). */
export function withRouteRows(catalog: readonly SlashEntryLike[]): SlashEntryLike[] {
  const missing = ROUTE_ROWS.filter((name) => !catalog.some((entry) => hasName(entry, name)));
  const rows = missing.map((name): SlashEntryLike => {
    const route = resolveRoute(`/${name}`);
    return { name, help: route ? `→ ${routeWords(route)}` : "", takesArgs: false, category: "navigation" };
  });
  return [...catalog, ...rows];
}

function listedEntries(catalog: readonly SlashEntryLike[]): SlashEntryLike[] {
  return catalog.filter((entry) => entry.hidden !== true && !entry.name.includes(" "));
}

/** The names of the listed commands (no alias). */
function commandNames(catalog: readonly SlashEntryLike[]): string[] {
  return listedEntries(catalog).map((entry) => entry.name);
}

/** Every name a typed word may have meant: the listed commands, their
 * aliases, then the navigation verbs. */
function knownNames(catalog: readonly SlashEntryLike[]): string[] {
  return [...commandNames(catalog), ...listedEntries(catalog).flatMap((entry) => entry.aliases ?? []), ...Object.keys(VERB_ROUTES)];
}

/** The command a word with no row to judge it by most likely meant: a
 * command's name that starts with it (`sess` → `sessions`), else any known
 * name that does, else the nearest by spelling. */
function meantName(typed: string, commands: readonly string[], names: readonly string[]): string | undefined {
  return startsName(typed, commands) ?? startsName(typed, names) ?? nearestName(typed, names);
}

/** Whether the letters of `typed` appear in `text` in order. */
function inOrder(typed: string, text: string): boolean {
  let at = 0;
  for (const letter of text.toLowerCase()) if (letter === typed[at]) at += 1;
  return at >= typed.length;
}

/** A near match of a mistyped name, judged by what its row shows: the
 * frozen filter also reads the classic help text, which a routed row does
 * not show (2027-01-01: `/workflws` listed `/work → Tasks` once the classic
 * Work pane's help named workflows). */
function shownNear(typed: string, row: SlashSuggestion, near: string): boolean {
  if (row.name === near || (row.aliases ?? []).includes(near)) return true;
  return [row.name, ...(row.aliases ?? []), row.help].some((text) => inOrder(typed, text));
}

/** `/Statu ` → `statu` (the form the order reads). */
function typedKey(line: string): string {
  return line.trim().replace(/^\//u, "").trim().toLowerCase();
}

/** A draft that is one word which could be a command's name. */
const ONE_NAME = /^[a-z][\w-]*$/u;

/** A slash port that also says whether its catalog has loaded. */
export interface SlashAdapter extends SlashPort {
  /** False until the catalog is in: nothing can be called unknown yet. */
  loaded(): boolean;
}

export function createSlashAdapter(load: () => Promise<SlashBackend> = loadFrozenSlash): SlashAdapter {
  let backend: SlashBackend | null = null;
  let catalog: SlashEntryLike[] = [];
  let names: string[] = [];
  let commands: string[] = [];
  let loading: Promise<SlashBackend> | null = null;

  const ready = (): Promise<SlashBackend> => {
    loading ??= load().then(async (loaded) => {
      catalog = withRouteRows(await loaded.loadCatalog());
      names = knownNames(catalog);
      commands = commandNames(catalog);
      backend = loaded;
      return loaded;
    });
    return loading;
  };

  const toSuggestion = (loaded: SlashBackend, entry: SlashEntryLike): SlashSuggestion => {
    // A bare verb that routes (`/models`, `/run`) needs no arguments: Enter
    // opens its page rather than asking for them.
    const route = resolveRoute(`/${entry.name}`);
    const row: SlashSuggestion = { name: entry.name, help: rowHelp(entry, route), needsArgs: route === null && loaded.needsArgs(entry) };
    if (BARE_RUNS.has(entry.name)) row.bareRuns = true;
    if ((entry.aliases ?? []).length > 0) row.aliases = [...(entry.aliases ?? [])];
    return row;
  };

  const isExact = (name: string): boolean => {
    if (!backend) return false;
    const needle = name.toLowerCase();
    return backend.exact(catalog, needle) !== undefined || backend.manifestKnows(needle);
  };

  /** The name a mistyped word most likely meant; none for a command, for
   * the start of one (its row is listed first) or for a line with arguments. */
  const nearest = (typed: string, entries: readonly SlashEntryLike[]): string | undefined => {
    if (!ONE_NAME.test(typed) || isExact(typed)) return undefined;
    const starts = (name: string): boolean => name.toLowerCase().startsWith(typed);
    if (entries.some((entry) => starts(entry.name) || (entry.aliases ?? []).some(starts))) return undefined;
    return nearestName(typed, names);
  };

  /** The filter's rows, with the nearest command's row among them. */
  const withNearest = (loaded: SlashBackend, entries: SlashEntryLike[], near: string | undefined): SlashEntryLike[] => {
    if (near === undefined || entries.some((entry) => hasName(entry, near))) return entries;
    const entry = loaded.exact(catalog, near);
    return entry && entry.hidden !== true ? [entry, ...entries] : entries;
  };

  return {
    async prime() {
      await ready();
    },
    loaded: () => backend !== null,
    suggest(line) {
      const loaded = backend;
      if (!loaded) return [];
      const typed = typedKey(line);
      const entries = loaded.filter(catalog, line).filter((entry) => entry.hidden !== true);
      const near = nearest(typed, entries);
      const rows = withNearest(loaded, entries, near).map((entry) => toSuggestion(loaded, entry));
      return orderRows(typed, near === undefined ? rows : rows.filter((row) => shownNear(typed, row, near)), near);
    },
    isExact,
    nearest(name) {
      const typed = name.toLowerCase();
      return backend && !isExact(typed) ? meantName(typed, commands, names) : undefined;
    },
    hint(line, rows) {
      const frozen = backend?.argHint ? backend.argHint(catalog, line, rows) : null;
      return frozen === null ? null : (ownHint(line) ?? frozen);
    },
    /** The line goes to the dispatcher as typed, whatever is loaded. */
    async dispatch(line) {
      const loaded = await ready();
      return loaded.dispatch(line);
    },
  };
}
