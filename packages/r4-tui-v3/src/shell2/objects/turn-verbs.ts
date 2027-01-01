/**
 * What a turn's verb does (2026-12-24, next-shell parity rows G21, G22,
 * keys C5 and C10 to C13). The menu lists the verbs (`menu/model.ts`
 * `turnVerbs`); this runs one through the ports the shell hands it, so the
 * rule is tested without a mounted shell.
 *
 * | Verb | What it does |
 * |---|---|
 * | `retry` of a failed turn | rewinds to its prompt (`session.truncate`) and sends the prompt again |
 * | `retry` of any other turn | sends the prompt again as a new turn; nothing is cut (the classic `r`) |
 * | `retry` of a `!command`'s turn that did not fail | the command comes back to the composer (2026-12-30): Enter runs it again, the old result is not sent as a new one |
 * | `edit` | rewinds to the prompt, which comes back to the composer |
 * | `details` | opens every block of the turn; closes them when all are open |
 * | `log` of a failed turn | `/log`: the activity log and the console's notices |
 * | `save` | `/save <turn id>`: the classic command, with its first-save confirmation |
 * | `fork` | `/fork`: a copy of the session (the server forks the whole session, not a part of it) |
 */

import { type SessionView, type Turn, turnsOf } from "../../../../r4-console-core/src/view/index";
import { parseShellRelay } from "../thread/local-rows";
import type { TurnVerbId } from "./types";

export interface TurnVerbPort {
  view(): SessionView;
  /** Cut the session back to a prompt; resolves to the prompt's text. */
  rewindTo(turnId: string): Promise<string>;
  /** Send a prompt (queued when a turn runs). */
  submit(text: string): void;
  setDraft(text: string): void;
  /** Run a slash command line. */
  dispatch(line: string): void;
  /** Open, or close, every block of the turn. */
  disclose(turnId: string): void;
  toast(text: string): void;
}

function failure(verb: string, error: unknown): string {
  return `✗ ${verb} failed: ${error instanceof Error ? error.message : String(error)}`;
}

function rewound(port: TurnVerbPort, turnId: string, verb: "retry" | "edit"): void {
  port.rewindTo(turnId).then(
    (text) => (verb === "edit" ? port.setDraft(text) : port.submit(text)),
    (error: unknown) => port.toast(failure(verb, error)),
  );
}

function retry(port: TurnVerbPort, turn: Turn | undefined, turnId: string): void {
  if (turn === undefined || turn.status === "failed") return rewound(port, turnId, "retry");
  // The turn of a `!command`: sending its text again would show an old
  // result as a new one. The command goes to the composer; Enter runs it.
  if (parseShellRelay(turn.user) !== undefined) return port.setDraft(turn.user);
  port.submit(turn.user);
}

const RUNNERS: Readonly<Record<TurnVerbId, (port: TurnVerbPort, turn: Turn | undefined, turnId: string) => void>> = {
  retry,
  edit: (port, _turn, turnId) => rewound(port, turnId, "edit"),
  details: (port, _turn, turnId) => port.disclose(turnId),
  log: (port) => port.dispatch("/log"),
  save: (port, _turn, turnId) => port.dispatch(`/save ${turnId}`),
  fork: (port) => port.dispatch("/fork"),
};

/** Run `verb` of the turn `turnId` of the session on screen. */
export function runTurnVerb(port: TurnVerbPort, turnId: string, verb: TurnVerbId): void {
  const turn = turnsOf(port.view()).find((candidate) => candidate.id === turnId);
  RUNNERS[verb](port, turn, turnId);
}

/** The turn Enter on an empty composer sends again (keys C5): the newest
 * turn of the session's own Thread, when it failed and has a prompt. A
 * bridge that exited is not retried here: Enter restarts it. */
export function retryableTurn(view: SessionView): Turn | undefined {
  const last = turnsOf(view).at(-1);
  if (last === undefined || last.status !== "failed" || last.user.trim() === "") return undefined;
  const exited = last.blocks.some((block) => block.error?.kind === "bridge_exit");
  return exited ? undefined : last;
}

export const RETRYING = "sending the failed prompt again";
