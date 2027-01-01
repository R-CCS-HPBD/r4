/**
 * shell2's sinks for the frozen dispatcher (plan 2026-11-24, UI-D1:
 * "shell2 calls it and supplies its own sinks for pane-open and notice
 * calls; it is never forked or edited").
 *
 * `commands/slash.ts` and the classic palette write to the classic store's
 * `actions`. shell2 does not draw that store, so the calls that would show
 * something are pointed at shell2: a notice or a card is command output
 * (`output.ts`), a pane is a route (`routes.ts`), a follow-up message is
 * sent through the session runtime, a draft goes into the composer.
 * Every other action keeps its classic body (state the frozen code reads
 * back, the setup overlays' open flags).
 *
 * Plan 2026-12-04 (gaps CN1, CN4, J3, S14): the list overlays with no
 * shell2 page (`CLASSIC_LIST_KINDS`: the connect menu, the source switcher,
 * session changes, governance, the skills and MCP toggles) open the classic
 * `ListOverlay`, mounted in shell2 (`classic-overlays.tsx`), through the
 * ORIGINAL `openListOverlay` the caller captured before the sinks went in.
 * 2026-12-24 (lane runs): a job's attempt timeline (`/job <id>`) is no
 * longer one of them: it is the job viewer, through the route `graph` with
 * the id `job:<id>` (`JOB_GRAPH_PREFIX`; `viewers/controller.ts` `openRun`). `/clear` and `/retry` empty the Thread through the projection
 * (the rail, `rail.ts`), so `clearChat` and `dropTranscriptTurns` are
 * no-ops here. `/btw <q>` is the host's (2026-12-25: a viewer that keeps the
 * session's last five, `viewers/side-questions.ts`), never a Thread turn. A message a
 * classic action sends (`sendChatMessage`: the web-access answer) is
 * shell2's message.
 *
 * 2026-12-24 (next-shell parity, audit slash.md A6, A9, A33 and E, teams
 * D7 to D9):
 * - `dispatchSlashFromChat` is the entry the mounted classic overlays call
 *   (a palette row, a slash picker's Enter, the connect wizard, a settings
 *   row). It goes to shell2's port, so the routes, the aliases and the
 *   output collector apply to it as to a typed line; the port calls the
 *   ORIGINAL entry, captured before the sinks went in.
 * - A keyed notice (`upsertSystemNotice`, `upsertExchangeNotice`) replaces
 *   the one of its key, and `setNoticeDetails` gives it its rows
 *   (`output.ts`): `/loops detail <id>` is one page that follows the loop.
 * - `openToolApproval` and `openAskUser` (`/venue approvals|questions`) set
 *   no classic card: the Ask is in the dock already (the rail's reply is
 *   projected), so the dock gets the keys.
 * - `tabCreate` and `tabOpenSession` are the Sessions controller's: a
 *   session is opened, or a new one started; no classic tab is made.
 * - `quietPollers` stops the classic team and loop polls nothing draws.
 *
 * `installSinks` replaces the named methods on the object it is given and
 * returns the undo; it never touches a method it was not given.
 */

import { LIST_ROUTES, PANE_ROUTES, type Route, paneRoute } from "./routes";
import { type OutputCollector, cardLines, errorCardLines } from "./output";
import type { Severity } from "../state/nav";
import { failedMark } from "../settings/active";
import { modeSaid } from "../state/mode-notice";
import type { TourFollow } from "./tour-follow";

/** Any function: the classic actions take many shapes. */
type AnyFn = (...args: never[]) => unknown;

/** The part of the classic `actions` object a sink replaces. */
export type ActionsLike = Record<string, unknown>;

export interface SinkHost {
  output: OutputCollector;
  /** Show a route (a pane the dispatcher or the palette opens). */
  route(route: Route): void;
  toast(text: string, severity?: Severity): void;
  /** A message a command hands back as a turn. */
  submit(text: string): void;
  /** A command's follow-up turn (`/code edit`, `/retry`, `/search`): a
   * relay, never an armed team-up's goal (review F5); absent: `submit`. */
  relay?(text: string): void;
  /** A command answered with a draft (`/teamup run ` needs its name). */
  setDraft(text: string): void;
  /** A line a mounted classic overlay runs: shell2's port (A33). Absent:
   * the classic entry, as before. */
  dispatch?(line: string): unknown;
  /** The dock's waiting Ask takes the keys (A6). */
  openAsk?(): void;
  /** Open the session `id`; "" starts a new one (classic `tabCreate`). */
  openSession?(id: string): void;
  /** `/btw <question>`, and bare `/btw` ("") for the page again. */
  sideQuestion?(question: string): void;
  /** A page shows this project job's result (2026-12-25): it is not
   * printed over it. Absent: every result is printed. */
  jobShown?(raw: unknown): boolean;
}

/** The list overlays the classic `ListOverlay` serves in shell2. Lane
 * knowledge, 2026-12-24: `changes`, `skills` and `mcp` left this set; the
 * Changes page and the Library's row actions serve them (`LIST_ROUTES`). */
export const CLASSIC_LIST_KINDS: ReadonlySet<string> = new Set(["connect", "sources", "governance"]);
/** `/job <id>` (the dispatcher's `openListOverlay("jobgraph", id)`) is the
 * route `graph` of `job:<id>`: the viewers open the job's viewer for it. */
export const JOB_GRAPH_PREFIX = "job:";

/** The host's relay, else its submit. */
function relayOf(host: SinkHost): (text: string) => void {
  return host.relay ? (one) => host.relay?.(one) : (one) => host.submit(one);
}

/** What the caller hands the sinks besides the host. */
export interface SinkExtras {
  /** The classic `openListOverlay`, captured before `installSinks`. */
  openListOverlay?: (kind: never, target?: never) => unknown;
  /** A message a classic action sends (`sendChatMessage`); absent: the
   * host's `submit`. */
  sendMessage?: (text: string) => void;
  /** The classic `dispatchSlashFromChat`, captured before `installSinks`. */
  dispatchSlash?: (line: string) => unknown;
  /** The tour's place (`tour-follow.ts`); absent: its notice is printed as it is. */
  tour?: TourFollow;
}

/** A notice the console says in words of its own, as a toast (2026-12-30):
 * a mode change (rubric-23: the same line whichever key made it) and the
 * tour's hand-over (persona-15: it names where `/tour` comes back).
 * Undefined: any other notice, which is command output. */
export function spokenNotice(said: string, tour?: TourFollow): string | undefined {
  return modeSaid([said]) ?? tour?.offered(said);
}

const text = (value: unknown): string => (typeof value === "string" ? value : String(value ?? ""));

/** A list overlay: the classic one for the kinds it serves, a route otherwise. */
function listSink(host: SinkHost, extras: SinkExtras): AnyFn {
  return (kind: unknown, target: unknown) => {
    const name = text(kind);
    const original = extras.openListOverlay;
    if (name === "jobgraph" && text(target) !== "") return host.route({ kind: "graph", id: `${JOB_GRAPH_PREFIX}${text(target)}` });
    if (original && CLASSIC_LIST_KINDS.has(name)) return original(name as never, (target ?? null) as never);
    return host.route(paneRoute(LIST_ROUTES, name));
  };
}

/** A classic overlay's line: shell2's port; a host without one (a test's
 * stand-in) keeps the classic entry. */
function dispatchSink(host: SinkHost, extras: SinkExtras): AnyFn {
  return (line: unknown) => (host.dispatch ? host.dispatch(text(line)) : extras.dispatchSlash?.(text(line)));
}

/** The session a classic tab would hold (`tabCreate({sessionId})`). */
function sessionOf(opts: unknown): string {
  const id = typeof opts === "object" && opts !== null ? (opts as { sessionId?: unknown }).sessionId : undefined;
  return typeof id === "string" ? id : "";
}

/** `tabCreate`, `tabOpenSession`: a session of shell2, never a classic tab
 * (a tab runtime would start a second bridge). `tabCreate` answers null,
 * "no tab": its callers then add no "opened in tab N" notice. */
function tabSinks(host: SinkHost): Record<string, AnyFn> {
  return {
    tabCreate: (opts: unknown) => {
      host.openSession?.(sessionOf(opts));
      return null;
    },
    tabOpenSession: (id: unknown) => {
      host.openSession?.(text(id));
      return Promise.resolve(true);
    },
  };
}

const SEVERITIES: ReadonlySet<unknown> = new Set<Severity>(["info", "success", "warning", "error"]);

/** A notification of the classic store as a toast. An error keeps the
 * failed mark. The severity goes with the text (2026-12-25): a warning was
 * read as plain news from its words, so it left after a moment and `/log`
 * did not count it as unread. */
function notifySink(host: SinkHost): AnyFn {
  return (severity: unknown, title: unknown, message: unknown) => {
    const words = `${text(title)}: ${text(message)}`;
    const said = severity === "error" ? `${failedMark()} ${words}` : words;
    return SEVERITIES.has(severity) ? host.toast(said, severity as Severity) : host.toast(said);
  };
}

/** The sinks, by the name of the classic action they replace. */
export function classicSinks(host: SinkHost, extras: SinkExtras = {}): Record<string, AnyFn> {
  const print = (value: unknown): void => host.output.add(text(value));
  const notice = (value: unknown): void => {
    const spoken = spokenNotice(text(value), extras.tour);
    return spoken === undefined ? print(value) : host.toast(spoken);
  };
  const keyed = (key: unknown, value: unknown): void => host.output.upsert(text(key), text(value));
  const send = extras.sendMessage ?? ((one: string) => host.submit(one));
  const openAsk = (): void => host.openAsk?.();
  return {
    sendSystemNotice: notice,
    upsertSystemNotice: keyed,
    upsertExchangeNotice: keyed,
    setNoticeDetails: (key: unknown, lines: unknown) => host.output.details(text(key), Array.isArray(lines) ? lines.map(text) : []),
    dispatchSlashFromChat: dispatchSink(host, extras),
    openToolApproval: openAsk,
    openAskUser: openAsk,
    ...tabSinks(host),
    sendMgmtCard: (type: unknown, payload: unknown) => print(cardLines(text(type), payload).join("\n")),
    sendErrorCard: (card: { what?: unknown; detail?: unknown }) => print(errorCardLines(card ?? {}).join("\n")),
    notify: notifySink(host),
    openPane: (view: unknown) => host.route(paneRoute(PANE_ROUTES, text(view))),
    openListOverlay: listSink(host, extras),
    openHelp: () => host.route({ kind: "help" }),
    toggleHelp: () => host.route({ kind: "help" }),
    requestQuit: () => host.route({ kind: "quit" }),
    sendFollowUps: (texts: unknown) => {
      // Relays (classic `sendFollowUps`): an armed team-up never takes them (F5).
      for (const one of Array.isArray(texts) ? texts : []) if (text(one).trim() !== "") relayOf(host)(text(one));
    },
    setPendingChatDraft: (draft: unknown) => {
      extras.tour?.drafted(text(draft));
      host.setDraft(text(draft));
    },
    askBtw: (question: unknown) => host.sideQuestion?.(text(question)),
    sendChatMessage: (message: unknown) => {
      if (text(message).trim() !== "") send(text(message));
    },
    clearChat: () => undefined,
    dropTranscriptTurns: () => undefined,
  };
}

/** A classic store's actions with their background polls (`stores/loops.ts`,
 * `stores/teams.ts`). */
export interface PollerActions {
  loops: ActionsLike;
  teams: ActionsLike;
}

type QuietOpts = { quiet?: boolean } | undefined;

/**
 * The classic team and loop stores poll the bridge on their own timers
 * (4 s and 8 s) once a frozen command touched them, for panes shell2 does
 * not draw; the Task poll reads the same rows through the rail (teams D9,
 * 2026-12-24). Their timers are module-private, so the calls a tick makes
 * are replaced instead: the quiet reads answer at once without a request.
 * One poll stays: a loop's detail, while `following` says its keyed notice
 * is on the output page on screen (A9, `/loops detail <id>`).
 */
export function quietPollers(actions: PollerActions, following: (key: string) => boolean): { loops: Record<string, AnyFn>; teams: Record<string, AnyFn> } {
  const done = (): Promise<void> => Promise.resolve();
  const list = actions.loops.list as (opts: QuietOpts) => unknown;
  const detail = actions.loops.detail as (id: string, opts: QuietOpts) => unknown;
  return {
    loops: {
      list: (opts: QuietOpts) => (opts?.quiet ? done() : list.call(actions.loops, opts)),
      detail: (id: string, opts: QuietOpts) => (opts?.quiet && !following(`loop:${id}`) ? done() : detail.call(actions.loops, id, opts)),
    },
    teams: { _pollStatusQuiet: done, _pollListQuiet: done },
  };
}

/** Put the quiet sinks on the two stores' actions; the result undoes it. */
export function installQuiet(actions: PollerActions, following: (key: string) => boolean): () => void {
  const sinks = quietPollers(actions, following);
  const undo = [installSinks(actions.loops, sinks.loops), installSinks(actions.teams, sinks.teams)];
  return () => {
    for (const one of undo) one();
  };
}

/** Point the named methods of `target` at `sinks`; the result undoes it. */
export function installSinks(target: ActionsLike, sinks: Record<string, AnyFn>): () => void {
  const saved = Object.keys(sinks).map((name) => [name, target[name]] as const);
  for (const [name, sink] of Object.entries(sinks)) target[name] = sink;
  return () => {
    for (const [name, original] of saved) target[name] = original;
  };
}
