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
  /** A message a command hands back as a turn (`/code edit`, `/retry`). */
  submit(text: string): void;
  /** A command answered with a draft (`/teamup run ` needs its name). */
  setDraft(text: string): void;
}

export const BTW_FOLDED = "/btw is folded into the queue: type the question as a message";

const text = (value: unknown): string => (typeof value === "string" ? value : String(value ?? ""));

/** The sinks, by the name of the classic action they replace. */
export function classicSinks(host: SinkHost): Record<string, AnyFn> {
  const notice = (value: unknown): void => host.output.add(text(value));
  const keyed = (_key: unknown, value: unknown): void => notice(value);
  return {
    sendSystemNotice: notice,
    upsertSystemNotice: keyed,
    upsertExchangeNotice: keyed,
    sendMgmtCard: (type: unknown, payload: unknown) => notice(cardLines(text(type), payload).join("\n")),
    sendErrorCard: (card: { what?: unknown; detail?: unknown }) => notice(errorCardLines(card ?? {}).join("\n")),
    notify: (_severity: unknown, title: unknown, message: unknown) => host.toast(`${text(title)}: ${text(message)}`),
    openPane: (view: unknown) => host.route(paneRoute(PANE_ROUTES, text(view))),
    openListOverlay: (kind: unknown) => host.route(paneRoute(LIST_ROUTES, text(kind))),
    openHelp: () => host.route({ kind: "help" }),
    toggleHelp: () => host.route({ kind: "help" }),
    requestQuit: () => host.route({ kind: "quit" }),
    sendFollowUps: (texts: unknown) => {
      for (const one of Array.isArray(texts) ? texts : []) if (text(one).trim() !== "") host.submit(text(one));
    },
    setPendingChatDraft: (draft: unknown) => host.setDraft(text(draft)),
    askBtw: () => host.toast(BTW_FOLDED),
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
