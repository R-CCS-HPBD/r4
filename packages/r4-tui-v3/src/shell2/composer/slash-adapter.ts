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

import { type Route, resolveRoute, routeWords } from "../commands/routes";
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

/** A row's text: where shell2 goes for a navigation verb, else its help. */
function rowHelp(entry: SlashEntryLike, route: Route | null): string {
  return route && ROUTED_HELP.has(route.kind) ? `→ ${routeWords(route)}` : entry.help;
}

/** The help page's catalog row of a navigation verb (review R9): where
 * shell2 takes you; undefined for a command the frozen code runs. */
export function routedHelp(name: string): string | undefined {
  const route = resolveRoute(`/${name}`);
  return route && ROUTED_HELP.has(route.kind) ? `→ ${routeWords(route)}` : undefined;
}

export function createSlashAdapter(load: () => Promise<SlashBackend> = loadFrozenSlash): SlashPort {
  let backend: SlashBackend | null = null;
  let catalog: SlashEntryLike[] = [];
  let loading: Promise<SlashBackend> | null = null;

  const ready = (): Promise<SlashBackend> => {
    loading ??= load().then(async (loaded) => {
      catalog = await loaded.loadCatalog();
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
    if ((entry.aliases ?? []).length > 0) row.aliases = [...(entry.aliases ?? [])];
    return row;
  };

  return {
    async prime() {
      await ready();
    },
    suggest(line) {
      const loaded = backend;
      if (!loaded) return [];
      return loaded
        .filter(catalog, line)
        .filter((entry) => entry.hidden !== true)
        .map((entry) => toSuggestion(loaded, entry));
    },
    isExact(name) {
      if (!backend) return false;
      const needle = name.toLowerCase();
      return backend.exact(catalog, needle) !== undefined || backend.manifestKnows(needle);
    },
    hint(line, rows) {
      return backend?.argHint ? backend.argHint(catalog, line, rows) : null;
    },
    /** The line goes to the dispatcher as typed, whatever is loaded. */
    async dispatch(line) {
      const loaded = await ready();
      return loaded.dispatch(line);
    },
  };
}
