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
 * session changes, governance, the skills and MCP toggles, a job's attempt
 * timeline) open the classic `ListOverlay`, mounted in shell2
 * (`classic-overlays.tsx`), through the ORIGINAL `openListOverlay` the
 * caller captured before the sinks went in; the target (`/job <id>`) is
 * passed on. `/clear` and `/retry` empty the Thread through the projection
 * (the rail, `rail.ts`), so `clearChat` and `dropTranscriptTurns` are
 * no-ops here. `/btw <q>` asks `session.side_question` through the rail and
 * shows the answer on the output page, never as a Thread turn. A message a
 * classic action sends (`sendChatMessage`: the web-access answer) is
 * shell2's message.
 *
 * `installSinks` replaces the named methods on the object it is given and
 * returns the undo; it never touches a method it was not given.
 */

import { LIST_ROUTES, PANE_ROUTES, type Route, paneRoute } from "./routes";
import { type OutputCollector, cardLines, errorCardLines } from "./output";

/** Any function: the classic actions take many shapes. */
type AnyFn = (...args: never[]) => unknown;

/** The part of the classic `actions` object a sink replaces. */
export type ActionsLike = Record<string, unknown>;

export interface SinkHost {
  output: OutputCollector;
  /** Show a route (a pane the dispatcher or the palette opens). */
  route(route: Route): void;
  toast(text: string): void;
  /** A message a command hands back as a turn. */
  submit(text: string): void;
  /** A command's follow-up turn (`/code edit`, `/retry`, `/search`): a
   * relay, never an armed team-up's goal (review F5); absent: `submit`. */
  relay?(text: string): void;
  /** A command answered with a draft (`/teamup run ` needs its name). */
  setDraft(text: string): void;
}

/** `/btw` with no bridge (offline): the side question cannot be asked. */
export const BTW_FOLDED = "/btw needs the bridge: no side question offline";
/** The output page's title for a side question's answer. */
export const BTW_TITLE = "side question (not recorded)";
export const BTW_TIMEOUT_MS = 120_000;

/** The list overlays the classic `ListOverlay` serves in shell2. */
export const CLASSIC_LIST_KINDS: ReadonlySet<string> = new Set(["connect", "sources", "changes", "governance", "skills", "mcp", "jobgraph"]);

/** The host's relay, else its submit. */
function relayOf(host: SinkHost): (text: string) => void {
  return host.relay ? (one) => host.relay?.(one) : (one) => host.submit(one);
}

/** The bridge as a sink calls it (the rail, `rail.ts`). */
export interface SinkBridge {
  request(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<unknown>;
}

/** What the caller hands the sinks besides the host. */
export interface SinkExtras {
  /** The classic `openListOverlay`, captured before `installSinks`. */
  openListOverlay?: (kind: never, target?: never) => unknown;
  /** shell2's rail; null offline. */
  bridge?: () => SinkBridge | null;
  /** A message a classic action sends (`sendChatMessage`); absent: the
   * host's `submit`. */
  sendMessage?: (text: string) => void;
}

const text = (value: unknown): string => (typeof value === "string" ? value : String(value ?? ""));

/** A list overlay: the classic one for the kinds it serves, a route otherwise. */
function listSink(host: SinkHost, extras: SinkExtras): AnyFn {
  return (kind: unknown, target: unknown) => {
    const name = text(kind);
    const original = extras.openListOverlay;
    if (original && CLASSIC_LIST_KINDS.has(name)) return original(name as never, (target ?? null) as never);
    return host.route(paneRoute(LIST_ROUTES, name));
  };
}

function answerOf(reply: unknown): string {
  const answer = typeof reply === "object" && reply !== null ? (reply as { answer?: unknown }).answer : undefined;
  return text(answer).trim() || "(no answer)";
}

async function sideAnswer(bridge: SinkBridge, question: string): Promise<string> {
  try {
    return answerOf(await bridge.request("session.side_question", { question }, BTW_TIMEOUT_MS));
  } catch (error) {
    return `✗ side question failed: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/** `/btw <q>`: the side question, answered on the output page (two lines
 * or more, so never a toast). Nothing enters the Thread. */
export async function askSideQuestion(host: SinkHost, bridge: SinkBridge | null, question: string): Promise<void> {
  const q = question.trim();
  if (q === "") return;
  if (!bridge) return host.toast(BTW_FOLDED);
  const answer = await sideAnswer(bridge, q);
  host.output.begin(BTW_TITLE);
  host.output.add(`Q: ${q}`);
  host.output.add(answer);
  host.output.end();
}

/** The sinks, by the name of the classic action they replace. */
export function classicSinks(host: SinkHost, extras: SinkExtras = {}): Record<string, AnyFn> {
  const notice = (value: unknown): void => host.output.add(text(value));
  const keyed = (_key: unknown, value: unknown): void => notice(value);
  const send = extras.sendMessage ?? ((one: string) => host.submit(one));
  return {
    sendSystemNotice: notice,
    upsertSystemNotice: keyed,
    upsertExchangeNotice: keyed,
    sendMgmtCard: (type: unknown, payload: unknown) => notice(cardLines(text(type), payload).join("\n")),
    sendErrorCard: (card: { what?: unknown; detail?: unknown }) => notice(errorCardLines(card ?? {}).join("\n")),
    notify: (_severity: unknown, title: unknown, message: unknown) => host.toast(`${text(title)}: ${text(message)}`),
    openPane: (view: unknown) => host.route(paneRoute(PANE_ROUTES, text(view))),
    openListOverlay: listSink(host, extras),
    openHelp: () => host.route({ kind: "help" }),
    toggleHelp: () => host.route({ kind: "help" }),
    requestQuit: () => host.route({ kind: "quit" }),
    sendFollowUps: (texts: unknown) => {
      // Relays (classic `sendFollowUps`): an armed team-up never takes them (F5).
      for (const one of Array.isArray(texts) ? texts : []) if (text(one).trim() !== "") relayOf(host)(text(one));
    },
    setPendingChatDraft: (draft: unknown) => host.setDraft(text(draft)),
    askBtw: (question: unknown) => askSideQuestion(host, extras.bridge?.() ?? null, text(question)),
    sendChatMessage: (message: unknown) => {
      if (text(message).trim() !== "") send(text(message));
    },
    clearChat: () => undefined,
    dropTranscriptTurns: () => undefined,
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
