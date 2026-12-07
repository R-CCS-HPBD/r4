/**
 * Where a navigation verb goes in shell2 (plan 2026-11-24, UI-D2): "Slash
 * verbs resolve to a page, a picker, Tasks, or a toast naming the
 * replacement; they never create user messages." Pure.
 *
 * Two inputs reach the same table: a typed `/verb` (resolved here, before
 * the frozen `commands/slash.ts` is called at all) and a pane the frozen
 * dispatcher or the classic palette asks to open (`actions.openPane`,
 * caught by `sinks.ts`). A verb with arguments is not navigation: `/loop
 * stop L1`, `/sessions resume x` go to the frozen dispatcher. One
 * exception: `/run <name>[@<version>]` is the run form of that workflow.
 */

import { MANIFEST_ROWS, aliasCanon } from "../../commands/catalog-manifest";
import type { PageId } from "../pages/types";

/** The pages of lane UX-S6a (`pages/`, mounted since the wave-4 join of
 * 2026-11-27). A host without them (`openPage` absent or false) lets a
 * typed verb through to the frozen dispatcher, and a pane the dispatcher
 * opens answers with `pageNotYet`. */
export type PageName = PageId;

export type Route =
  | { kind: "tasks" }
  | { kind: "sessions" }
  | { kind: "help"; topic?: string }
  | { kind: "palette" }
  | { kind: "quit" }
  | { kind: "page"; page: PageName; target?: string }
  | { kind: "toast"; text: string }
  | { kind: "graph"; id: string }
  | { kind: "new-session" }
  | { kind: "resume"; id: string }
  | { kind: "undo" }
  | { kind: "rewind" };

const TASKS: Route = { kind: "tasks" };
const page = (name: PageName): Route => ({ kind: "page", page: name });
const toast = (text: string): Route => ({ kind: "toast", text });

/** The classic panes (`WorkspaceState["paneView"]`) and the list overlays
 * (`openListOverlay`), by name. */
export const PANE_ROUTES: Readonly<Record<string, Route>> = {
  dashboard: page("status"),
  research: toast("the Research pane is removed: research loops are Tasks (^T)"),
  tasks: TASKS,
  work: TASKS,
  loop: TASKS,
  knowledge: page("library"),
  catalog: page("library"),
  infrastructure: page("compute"),
  settings: page("settings"),
  logs: page("log"),
  sessions: { kind: "sessions" },
  codeview: toast("code changes open as a diff artifact (not in this preview yet)"),
  term: toast("the terminal is an artifact viewer (not in this preview yet)"),
};

export const LIST_ROUTES: Readonly<Record<string, Route>> = {
  skills: page("library"),
  mcp: page("library"),
  workflow: page("library"),
  sources: page("library"),
  connect: page("library"),
  jobgraph: page("compute"),
  changes: PANE_ROUTES.codeview as Route,
  governance: page("settings"),
};

/** Bare navigation verbs. `/overview`, `/research`, `/loop`, `/logs`,
 * `/sessions`, `/term` with arguments are commands, not navigation. */
export const VERB_ROUTES: Readonly<Record<string, Route>> = {
  overview: PANE_ROUTES.dashboard as Route,
  dashboard: PANE_ROUTES.dashboard as Route,
  research: PANE_ROUTES.research as Route,
  tasks: TASKS,
  work: TASKS,
  workflows: TASKS,
  team: TASKS,
  bg: TASKS,
  loop: TASKS,
  catalog: page("library"),
  library: page("library"),
  infra: page("compute"),
  compute: page("compute"),
  endpoint: page("compute"),
  run: page("run"),
  settings: page("settings"),
  models: page("models"),
  project: page("projects"),
  projects: page("projects"),
  logs: page("log"),
  log: page("log"),
  status: page("status"),
  health: page("status"),
  sessions: { kind: "sessions" },
  tab: { kind: "sessions" },
  new: { kind: "new-session" },
  undo: { kind: "undo" },
  rewind: { kind: "rewind" },
  codeview: PANE_ROUTES.codeview as Route,
  term: PANE_ROUTES.term as Route,
  terminal: PANE_ROUTES.term as Route,
  help: { kind: "help" },
  keys: { kind: "help" },
  palette: { kind: "palette" },
  quit: { kind: "quit" },
  exit: { kind: "quit" },
};

/** Verbs that route whatever their arguments: `/help teamup` is the page. */
const ROUTE_WITH_ARGS: ReadonlySet<string> = new Set(["help", "keys", "quit", "exit"]);

/** `/workflow graph [<id>]`: the run's DAG in the viewer of lane UX-S6b
 * (`viewers/`, `openRun`); with no id, the newest run's (`openRun("")`). */
const WORKFLOW_GRAPH = /^\/workflow\s+graph(?:\s+(\S+))?\s*$/iu;

/** `/run <name>[@<version>]`: that workflow's run form (lane UX-S6a). */
const RUN_FORM = /^\/run\s+(\S[\s\S]*)$/iu;

/** `/?` and `/? <topic>`: the manifest's alias of help (`splitCommand`
 * needs a letter, so it is matched on its own). */
const HELP_MARK = /^\/\?(?:$|\s+(\S*))/u;

/** The help route; with a topic (`/help teamup`) the page opens at it. */
const helpRoute = (topic: string): Route => (topic === "" ? { kind: "help" } : { kind: "help", topic });

/** `/sessions resume <id>` (and `/resume <id>`, canonicalized to it). */
const RESUME_ID = /^resume\s+(\S+)$/iu;

/** Classic tabs are sessions in shell2: what a `/tab <verb>` says. */
export const TAB_TOAST = "tabs are sessions: ^K lists them, ^N starts one";

/** `/name args` → name and args; null for a line that is not a command. */
export function splitCommand(line: string): { name: string; args: string } | null {
  const match = /^\/([A-Za-z][\w-]*)(?:\s+([\s\S]*))?$/u.exec(line.trim());
  if (!match) return null;
  return { name: (match[1] ?? "").toLowerCase(), args: (match[2] ?? "").trim() };
}

/** Alias → its row's name (manifest, read-only). A row's own name wins and
 * the first row that declares an alias keeps it, as `catalog-manifest.ts`
 * resolves them: `/teamup` stays the `teamup` row. A Map: the keys are
 * user input (`/constructor`). */
function aliasRows(): ReadonlyMap<string, string> {
  const names = new Set(MANIFEST_ROWS.map((row) => row.name));
  const map = new Map<string, string>();
  for (const row of MANIFEST_ROWS) {
    const aliases = [...row.aliases, ...(row.interceptAliases ?? [])].filter((alias) => !names.has(alias) && !map.has(alias));
    for (const alias of aliases) map.set(alias, row.name);
  }
  return map;
}
const ALIAS_ROWS = aliasRows();

type Parsed = { name: string; args: string };

/** A command under its canonical name: `/model x` is `/models x`,
 * `/resume <id>` is `/sessions resume <id>` (the manifest's `canon`). */
export function canonicalCommand(parsed: Parsed): Parsed {
  const canon = aliasCanon(parsed.name);
  if (canon) return canon(parsed.args);
  const row = ALIAS_ROWS.get(parsed.name);
  return row === undefined ? parsed : { name: row, args: parsed.args };
}

/** The typed line under its canonical name; a line that is not a command,
 * or names no alias, comes back as it is. */
export function canonicalLine(line: string): string {
  const parsed = splitCommand(line);
  if (!parsed) return line;
  const next = canonicalCommand(parsed);
  if (next.name === parsed.name && next.args === parsed.args) return line;
  return next.args ? `/${next.name} ${next.args}` : `/${next.name}`;
}

/** Argument forms that route: `/tab <verb>`, `/sessions resume <id>`. */
function verbArgumentRoute(parsed: Parsed): Route | null {
  if (parsed.name === "tab") return parsed.args.toLowerCase() === "new" ? { kind: "new-session" } : toast(TAB_TOAST);
  const resume = parsed.name === "sessions" ? RESUME_ID.exec(parsed.args) : null;
  return resume ? { kind: "resume", id: resume[1] ?? "" } : null;
}

/** The verbs that route with their argument (`/workflow graph [<id>]`,
 * `/run <name>[@<version>]`) and `/?`; null for any other line. */
function argumentRoute(line: string): Route | null {
  const help = HELP_MARK.exec(line);
  if (help) return helpRoute(help[1] ?? "");
  const graph = WORKFLOW_GRAPH.exec(line);
  if (graph) return { kind: "graph", id: graph[1] ?? "" };
  const run = RUN_FORM.exec(line);
  return run ? { kind: "page", page: "run", target: (run[1] ?? "").trim() } : null;
}

/** A canonical command's route: an argument form, a bare verb, or a verb
 * that routes whatever its arguments. */
function commandRoute(parsed: Parsed): Route | null {
  if (parsed.name === "help") return helpRoute(parsed.args.split(/\s+/u)[0] ?? "");
  if (parsed.args !== "" && !ROUTE_WITH_ARGS.has(parsed.name)) return verbArgumentRoute(parsed);
  return Object.hasOwn(VERB_ROUTES, parsed.name) ? (VERB_ROUTES[parsed.name] ?? null) : null;
}

/** The route of a typed line; null: the frozen dispatcher takes it. */
export function resolveRoute(line: string): Route | null {
  const special = argumentRoute(line.trim());
  if (special) return special;
  const parsed = splitCommand(line);
  return parsed ? commandRoute(canonicalCommand(parsed)) : null;
}

/** The route of a classic pane or list overlay; a toast for one unknown. */
export function paneRoute(table: Readonly<Record<string, Route>>, name: string): Route {
  return (Object.hasOwn(table, name) ? table[name] : undefined) ?? toast(`${name} is not in this preview`);
}

const PAGE_TITLES: Readonly<Record<PageName, string>> = {
  settings: "Settings (/settings)",
  library: "the Library (/library)",
  compute: "Compute (/infra)",
  run: "the run form (/run)",
  models: "the model list (/models)",
  projects: "the project list (/projects)",
  status: "the status page (/status)",
  log: "the log (/log)",
};

/** What a page route says while its page is not mounted. */
export function pageNotYet(name: PageName): string {
  return `${PAGE_TITLES[name]} is not in this preview yet`;
}

const ROUTE_WORDS: Readonly<Record<Exclude<Route["kind"], "page" | "toast">, string>> = {
  tasks: "Tasks (^T)",
  sessions: "Sessions (^K)",
  help: "this page",
  palette: "the palette (^P)",
  quit: "quit",
  graph: "the run's DAG",
  "new-session": "a new session (^N)",
  resume: "resume that session",
  undo: "undo the last turn",
  rewind: "rewind to an earlier prompt (Esc Esc)",
};

/** The routes that take an argument, as the help page names them. */
const ARGUMENT_ROWS: ReadonlyArray<{ keys: string; action: string }> = [
  { keys: "/sessions resume <id>, /resume <id>", action: ROUTE_WORDS.resume },
  { keys: "/workflow graph [<id>], Alt+W", action: "the run's DAG (no id: the newest run)" },
  { keys: "/run <name>[@<version>]", action: "that workflow's run form" },
  { keys: "/tab new", action: ROUTE_WORDS["new-session"] },
  { keys: "/? [<topic>]", action: "this page" },
];

/** Where a route takes you, in words (the help page's command rows). */
export function routeWords(route: Route): string {
  if (route.kind === "page") return PAGE_TITLES[route.page];
  if (route.kind === "toast") return route.text;
  return ROUTE_WORDS[route.kind];
}

/** The navigation verbs grouped by where they go (`/tasks /work …` →
 * Tasks), then the routes that take an argument. */
export function navigationRows(): Array<{ keys: string; action: string }> {
  const groups = new Map<string, string[]>();
  for (const [verb, route] of Object.entries(VERB_ROUTES)) {
    const words = routeWords(route);
    groups.set(words, [...(groups.get(words) ?? []), `/${verb}`]);
  }
  return [...[...groups].map(([action, verbs]) => ({ keys: verbs.join(" "), action })), ...ARGUMENT_ROWS];
}
