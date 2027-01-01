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
 *
 * 2026-12-24 (next-shell parity, audit slash.md): `/tab <verb>` is a move
 * between sessions (A5); `/bg` and `/teamup list` are printed here and
 * `/teamup status <id>` is that team's page (A13, A24); `/undo` and
 * `/rewind` route whatever follows them (A26); `/workflow graph <id>`
 * routes on its first token (A27); `/run list|show|create|update` is the
 * companion's command, not a workflow's run form (A1); `/settings ambient`
 * is refused in words (A20).
 */

import { MANIFEST_ROWS, aliasCanon } from "../../commands/catalog-manifest";
import type { PageId } from "../pages/types";

/** The pages of lane UX-S6a (`pages/`, mounted since the wave-4 join of
 * 2026-11-27). A host without them (`openPage` absent or false) lets a
 * typed verb through to the frozen dispatcher, and a pane the dispatcher
 * opens answers with `pageNotYet`. */
export type PageName = PageId | ViewName;

/** A place that is not a page of `pages/` but opens the same way (the
 * host's `openPage`): the interactive terminal is a viewer (lane
 * `knowledge`, audit T1, 2026-12-24). Its `target` is the typed arguments
 * (`new`, `kill`, `share 80`). */
export type ViewName = "term";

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
  | { kind: "rewind" }
  | { kind: "tab"; verb: TabVerb; index?: number }
  | { kind: "team"; id: string }
  | { kind: "loop"; id: string }
  | { kind: "local"; command: LocalCommand };

/** A classic tab verb as a move between sessions (A5): the session after
 * or before the one on screen in the Sessions list, the n-th of that list,
 * the one this console showed before (`close` leaves to it, `reopen`
 * returns to the one left). */
export type TabVerb = "next" | "prev" | "jump" | "close" | "reopen";

/** Commands shell2 answers itself, on the output page (`local.ts`). */
export type LocalCommand = "bg" | "teams" | "mode" | "login";

const TASKS: Route = { kind: "tasks" };
const page = (name: PageName): Route => ({ kind: "page", page: name });
const toast = (text: string): Route => ({ kind: "toast", text });
const local = (command: LocalCommand): Route => ({ kind: "local", command });

/** The classic panes (`WorkspaceState["paneView"]`) and the list overlays
 * (`openListOverlay`), by name. */
export const PANE_ROUTES: Readonly<Record<string, Route>> = {
  dashboard: page("status"),
  // 2026-12-25 (teams RES-1): a page again; its loops are Tasks.
  research: page("research"),
  tasks: TASKS,
  work: TASKS,
  loop: TASKS,
  // Lane knowledge, 2026-12-24 (audits slash A3, A28, D): each has its own
  // page now; the palette rows of these panes come back with them.
  knowledge: page("knowledge"),
  catalog: page("catalog"),
  infrastructure: page("compute"),
  settings: page("settings"),
  logs: page("log"),
  sessions: { kind: "sessions" },
  codeview: page("changes"),
  term: page("term"),
};

export const LIST_ROUTES: Readonly<Record<string, Route>> = {
  skills: page("library"),
  mcp: page("library"),
  // 2026-12-30: the workflows have a page of their own.
  workflow: page("workflows"),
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
  // 2026-12-30: the registered workflows, on their own page (the bare
  // `/workflow` fell to the frozen code, which opened Tasks; the Library
  // listed them under `/skills` and `/mcp`). The runs are Tasks.
  workflow: page("workflows"),
  workflows: page("workflows"),
  team: TASKS,
  bg: local("bg"),
  // 2026-12-30 (persona-15): bare `/mode` printed nothing; `/mode <name>`
  // stays the frozen command's.
  mode: local("mode"),
  // 2026-12-30 (rubric-11): bare `/login` answered with one usage line,
  // cut at 80 columns; it lists the ways to sign in. `/login <token>`
  // stays the frozen command's.
  login: local("login"),
  loop: TASKS,
  catalog: page("catalog"),
  knowledge: page("knowledge"),
  changes: page("changes"),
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

/** Verbs that route whatever their arguments: `/help teamup` is the page.
 * `/undo`, `/rewind` and `/bg` take no argument in the classic shell either
 * (the manifest's `ignoresArgs`); with a trailing word they fell to the
 * frozen code, which reads the classic transcript shell2 never fills
 * ("nothing to undo", audit A26). */
const ROUTE_WITH_ARGS: ReadonlySet<string> = new Set(["help", "keys", "quit", "exit", "undo", "rewind", "bg"]);

/** `/workflow graph [<id>]`: the run's DAG in the viewer of lane UX-S6b
 * (`viewers/`, `openRun`); with no id, the newest run's (`openRun("")`).
 * Words after the id are ignored, as the classic shell ignores them (A27:
 * with two words the frozen code set a classic field nothing draws). */
const WORKFLOW_GRAPH = /^\/workflow\s+graph(?:\s+(\S+))?(?:\s[\s\S]*)?$/iu;

/** `/run <name>[@<version>]`: that workflow's run form (lane UX-S6a). */
const RUN_FORM = /^\/run\s+(\S[\s\S]*)$/iu;
/** The companion's own `/run` verbs (A2L agent runs, `r4/tui/commands.py`):
 * never a workflow named `list` (A1). */
const RUN_COMPANION_VERBS: ReadonlySet<string> = new Set(["list", "show", "create", "update"]);

/** `/workflow show|describe|info <name>[@<version>]`: that workflow's
 * definition page (2026-12-24, lane runs: the run viewer's `definition`
 * verb sends it; typed, it was the frozen dispatcher's text on the output
 * page while Enter on the Library row opened the page). */
const WORKFLOW_SHOW = /^\/workflow\s+(?:show|describe|info)\s+(\S+)\s*$/iu;

/** `/?` and `/? <topic>`: the manifest's alias of help (`splitCommand`
 * needs a letter, so it is matched on its own). */
const HELP_MARK = /^\/\?(?:$|\s+(\S*))/u;

/** The help route; with a topic (`/help teamup`) the page opens at it. */
const helpRoute = (topic: string): Route => (topic === "" ? { kind: "help" } : { kind: "help", topic });

/** `/sessions resume <id>` (and `/resume <id>`, canonicalized to it). */
const RESUME_ID = /^resume\s+(\S+)$/iu;

/** Classic tabs are sessions in shell2: what an unknown `/tab <verb>` says. */
export const TAB_TOAST = "tabs are sessions: ^K lists them, ^N starts one";
/** `/tab close <n>`: a session other than the one on screen is not closed
 * from here, and no session is deleted by leaving it. */
export const TAB_CLOSE_OTHER = "a session is left, not closed: /tab close leaves this one";
/** `/settings ambient …` (A20): shell2 draws no ambient event cards, so
 * the switch would change nothing. */
export const NO_AMBIENT = "no ambient event cards here: events are in /log and Tasks (^T)";

const TAB_MOVES: Readonly<Record<string, Route>> = {
  list: { kind: "sessions" },
  new: { kind: "new-session" },
  next: { kind: "tab", verb: "next" },
  prev: { kind: "tab", verb: "prev" },
  reopen: { kind: "tab", verb: "reopen" },
};

/** `/tab <verb>`: a move between sessions; a word that is none says so. */
function tabRoute(args: string): Route {
  const [verb = "", extra] = args.toLowerCase().split(/\s+/u);
  if (Object.hasOwn(TAB_MOVES, verb)) return TAB_MOVES[verb] as Route;
  if (verb === "close") return extra === undefined ? { kind: "tab", verb: "close" } : toast(TAB_CLOSE_OTHER);
  return /^[1-9]\d*$/u.test(verb) ? { kind: "tab", verb: "jump", index: Number(verb) } : toast(TAB_TOAST);
}

/** `/teamup list` and `/teamup status <id>` (`/team`, `/teams` too; audit
 * A24, teams TEAM-11): the classic shell filled its Work pane, which
 * shell2 has not. The list is printed; a team's status is its Task. Every
 * other verb (`on`, `run`, `logs`, …) is the frozen command's. */
function teamRoute(args: string): Route | null {
  const [verb = "", id = ""] = args.split(/\s+/u);
  if (verb.toLowerCase() === "list") return local("teams");
  return verb.toLowerCase() === "status" && id !== "" ? { kind: "team", id } : null;
}

/** `/loops detail|status <id>` and `/loop status <id>` (teams LOOP-1,
 * LOOP-3, 2026-12-25): the loop's viewer, which reads its head, tracks
 * and iterations and re-reads while it is open. `/loops list` and the
 * control verbs (`stop`, `pause`, `resume`) stay the frozen command's. */
const LOOP_VIEW_VERBS: ReadonlySet<string> = new Set(["detail", "status"]);
function loopRoute(args: string): Route | null {
  const [verb = "", id = ""] = args.split(/\s+/u);
  return LOOP_VIEW_VERBS.has(verb.toLowerCase()) && id !== "" ? { kind: "loop", id } : null;
}

/** `/settings ambient on|off`, `/settings ambient_cards …` (A20). */
function settingsRoute(args: string): Route | null {
  return /^ambient(?:_cards)?\b/iu.test(args) ? toast(NO_AMBIENT) : null;
}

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

/** `/health <anything but authz>` (2026-12-24, lane pages, slash A18): the
 * status page; the frozen report reads a workspace shell2 never fills. */
function healthRoute(args: string): Route | null {
  return args.trim().toLowerCase().startsWith("authz") ? null : { kind: "page", page: "status" };
}

/** `/workflow list` (`ls`): the Workflows page, grouped by the session's
 * project (2026-12-30: the frozen code printed every workflow the caller
 * may see, whatever project it was made for). Every other verb is the
 * frozen command's. */
function workflowRoute(args: string): Route | null {
  return /^(?:list|ls)$/iu.test(args.trim()) ? page("workflows") : null;
}

/** `/sessions resume <id>` (and `/resume <id>`). */
function sessionsRoute(args: string): Route | null {
  const resume = RESUME_ID.exec(args);
  return resume ? { kind: "resume", id: resume[1] ?? "" } : null;
}

/** The verbs with an argument form that routes, by canonical name. */
const ARGUMENT_FORMS: Readonly<Record<string, (args: string) => Route | null>> = {
  tab: tabRoute,
  sessions: sessionsRoute,
  team: teamRoute,
  teamup: teamRoute,
  loops: loopRoute,
  loop: loopRoute,
  settings: settingsRoute,
  health: healthRoute,
  workflow: workflowRoute,
  // Lane knowledge, 2026-12-24: `/term new|kill|share [lines]` (the terminal
  // viewer takes its verbs) and `/catalog <words>`, the server's search (C2).
  term: (args) => ({ kind: "page", page: "term", target: args }),
  catalog: (args) => ({ kind: "page", page: "catalog", target: args }),
};

/** Argument forms that route: `/tab <verb>`, `/sessions resume <id>`,
 * `/teamup list|status <id>`, `/loops detail|status <id>`,
 * `/settings ambient …`. */
function verbArgumentRoute(parsed: Parsed): Route | null {
  const form = Object.hasOwn(ARGUMENT_FORMS, parsed.name) ? ARGUMENT_FORMS[parsed.name] : undefined;
  return form ? form(parsed.args) : null;
}

/** `/run <target>`: the run form, unless the first word is one of the
 * companion's verbs. */
function runRoute(line: string): Route | null {
  const run = RUN_FORM.exec(line);
  const target = (run?.[1] ?? "").trim();
  if (!run || RUN_COMPANION_VERBS.has((target.split(/\s+/u)[0] ?? "").toLowerCase())) return null;
  return { kind: "page", page: "run", target };
}

/** The verbs that route with their argument (`/workflow graph [<id>]`,
 * `/run <name>[@<version>]`) and `/?`; null for any other line. */
function argumentRoute(line: string): Route | null {
  const help = HELP_MARK.exec(line);
  if (help) return helpRoute(help[1] ?? "");
  const graph = WORKFLOW_GRAPH.exec(line);
  if (graph) return { kind: "graph", id: graph[1] ?? "" };
  const show = WORKFLOW_SHOW.exec(line);
  if (show) return { kind: "page", page: "workflows", target: show[1] ?? "" };
  return runRoute(line);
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

/** The route of a classic pane or list overlay; a toast for one unknown
 * (2026-12-24: it said "not in this preview", which names no way on). */
export function paneRoute(table: Readonly<Record<string, Route>>, name: string): Route {
  return (Object.hasOwn(table, name) ? table[name] : undefined) ?? toast(`this console has no ${name} pane: ? lists where things are`);
}

const PAGE_TITLES: Readonly<Record<PageName, string>> = {
  settings: "Settings (/settings)",
  library: "the Library (/library)",
  workflows: "the workflows (/workflows)",
  // 2026-12-30 (rubric-08): the page is `/compute` on every screen that
  // names it; `/infra` still opens it.
  compute: "Compute (/compute)",
  run: "the run form (/run)",
  models: "the model list (/models)",
  projects: "the project list (/projects)",
  status: "the status page (/status)",
  log: "the log (/log)",
  term: "the terminal (/term)",
  changes: "Changes (/changes)",
  catalog: "the science catalog (/catalog)",
  knowledge: "Knowledge (/knowledge)",
  research: "Research (/research)",
};

/** What a page route says when its page did not open (a host without the
 * pages; 2026-12-24: it said "not in this preview yet"). */
export function pageNotYet(name: PageName): string {
  return `${PAGE_TITLES[name]} did not open: type its command to try again`;
}

const LOCAL_WORDS: Readonly<Record<LocalCommand, string>> = {
  bg: "background work, printed (running and finished `!` commands)",
  teams: "today's teams, printed",
  mode: "the session's mode and what each mode does, printed",
  login: "how to sign in, printed (/login <token> signs in)",
};

const ROUTE_WORDS: Readonly<Record<Exclude<Route["kind"], "page" | "toast" | "local">, string>> = {
  tasks: "Tasks (^T)",
  sessions: "Sessions (^K)",
  help: "this page",
  palette: "the palette (^P)",
  quit: "quit",
  graph: "the run's graph",
  "new-session": "a new session (^N)",
  resume: "resume that session",
  undo: "undo the last turn",
  rewind: "rewind to an earlier prompt (Esc Esc)",
  tab: "another session of this console",
  team: "that team's page",
  loop: "that loop's page",
};

/** The routes that take an argument, as the help page names them. */
const ARGUMENT_ROWS: ReadonlyArray<{ keys: string; action: string }> = [
  { keys: "/sessions resume <id>, /resume <id>", action: ROUTE_WORDS.resume },
  { keys: "/workflow graph [<id>], Alt+W", action: "the run's graph (no id: the newest run)" },
  { keys: "/run <name>[@<version>]", action: "that workflow's run form" },
  { keys: "/workflow show <name>[@<version>]", action: "that workflow's definition" },
  { keys: "/tab new", action: ROUTE_WORDS["new-session"] },
  { keys: "/tab next, /tab prev, /tab <n>", action: "the next, the previous, the n-th session of the Sessions list" },
  { keys: "/tab close, /tab reopen", action: "leave to the session shown before; return to the one left" },
  { keys: "/teamup status <id>", action: ROUTE_WORDS.team },
  { keys: "/teamup list", action: LOCAL_WORDS.teams },
  { keys: "/loops detail <id>, /loops status <id>", action: ROUTE_WORDS.loop },
  { keys: "/? [<topic>]", action: "this page" },
];

/** Where a route takes you, in words (the help page's command rows). */
export function routeWords(route: Route): string {
  if (route.kind === "page") return PAGE_TITLES[route.page];
  if (route.kind === "toast") return route.text;
  if (route.kind === "local") return LOCAL_WORDS[route.command];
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
