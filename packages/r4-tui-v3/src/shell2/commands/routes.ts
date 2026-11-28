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

import type { PageId } from "../pages/types";

/** The pages of lane UX-S6a (`pages/`, mounted since the wave-4 join of
 * 2026-11-27). A host without them (`openPage` absent or false) lets a
 * typed verb through to the frozen dispatcher, and a pane the dispatcher
 * opens answers with `pageNotYet`. */
export type PageName = PageId;

export type Route =
  | { kind: "tasks" }
  | { kind: "sessions" }
  | { kind: "help" }
  | { kind: "palette" }
  | { kind: "quit" }
  | { kind: "page"; page: PageName; target?: string }
  | { kind: "toast"; text: string }
  | { kind: "graph"; id: string };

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
  knowledge: page("library"),
  catalog: page("library"),
  library: page("library"),
  infra: page("compute"),
  compute: page("compute"),
  run: page("run"),
  settings: page("settings"),
  models: page("models"),
  project: page("projects"),
  projects: page("projects"),
  logs: page("log"),
  log: page("log"),
  status: page("status"),
  sessions: { kind: "sessions" },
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

/** `/workflow graph <id>`: the run's DAG in the viewer of lane UX-S6b
 * (`viewers/`, `openRun`); with no id, Tasks (the runs are Tasks). */
const WORKFLOW_GRAPH = /^\/workflow\s+graph(?:\s+(\S+))?\s*$/iu;

/** `/run <name>[@<version>]`: that workflow's run form (lane UX-S6a). */
const RUN_FORM = /^\/run\s+(\S[\s\S]*)$/iu;

/** `/name args` → name and args; null for a line that is not a command. */
export function splitCommand(line: string): { name: string; args: string } | null {
  const match = /^\/([A-Za-z][\w-]*)(?:\s+([\s\S]*))?$/u.exec(line.trim());
  if (!match) return null;
  return { name: (match[1] ?? "").toLowerCase(), args: (match[2] ?? "").trim() };
}

/** The two verbs that route with their argument: `/workflow graph [<id>]`
 * and `/run <name>[@<version>]`; null for any other line. */
function argumentRoute(line: string): Route | null {
  const graph = WORKFLOW_GRAPH.exec(line);
  if (graph) return graph[1] ? { kind: "graph", id: graph[1] } : TASKS;
  const run = RUN_FORM.exec(line);
  return run ? { kind: "page", page: "run", target: (run[1] ?? "").trim() } : null;
}

/** The route of a typed line; null: the frozen dispatcher takes it. */
export function resolveRoute(line: string): Route | null {
  const special = argumentRoute(line.trim());
  if (special) return special;
  const parsed = splitCommand(line);
  if (!parsed || !Object.hasOwn(VERB_ROUTES, parsed.name)) return null;
  if (parsed.args !== "" && !ROUTE_WITH_ARGS.has(parsed.name)) return null;
  return VERB_ROUTES[parsed.name] ?? null;
}

/** The route of a classic pane or list overlay; a toast for one unknown. */
export function paneRoute(table: Readonly<Record<string, Route>>, name: string): Route {
  return (Object.hasOwn(table, name) ? table[name] : undefined) ?? toast(`${name} is not in this preview`);
}

const PAGE_TITLES: Readonly<Record<PageName, string>> = {
  settings: "Settings (/settings)",
  library: "the Library (/knowledge)",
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
};

/** Where a route takes you, in words (the help page's command rows). */
export function routeWords(route: Route): string {
  if (route.kind === "page") return PAGE_TITLES[route.page];
  if (route.kind === "toast") return route.text;
  return ROUTE_WORDS[route.kind];
}

/** The navigation verbs grouped by where they go: `/tasks /work …` → Tasks. */
export function navigationRows(): Array<{ keys: string; action: string }> {
  const groups = new Map<string, string[]>();
  for (const [verb, route] of Object.entries(VERB_ROUTES)) {
    const words = routeWords(route);
    groups.set(words, [...(groups.get(words) ?? []), `/${verb}`]);
  }
  return [...groups].map(([action, verbs]) => ({ keys: verbs.join(" "), action }));
}
