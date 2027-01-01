/**
 * A team-up's, a loop's and a plan run's verbs from the Tasks list: what
 * the server answered, not "done" (2026-12-24, next-shell parity wave;
 * audit TEAM-10, D16, and TEAM-8 for `talk`).
 *
 * The verb runner of the list (`run-verb.ts`) toasts a fixed word once an
 * RPC answered. For these methods the answer matters: `teamup.run` on a
 * team that is over answers `started: false`; a cancel that the server
 * refused answers `ok: false`. `runTeamVerb` runs them and says the
 * answer; every other command stays with `runVerb`.
 */

import type { VerbCommand } from "../menu/types";
import { cancelSaid, runSaid, statusSaid, tailorSaid, talkSaid } from "../viewers/verbs-team";

export interface TeamVerbPort {
  /** A bridge RPC; rejects when it fails. */
  request(method: string, params: Readonly<Record<string, string>>): Promise<unknown>;
  toast(text: string): void;
  /** Switch the console to the session a reply names (`talk`). */
  openSession?(sessionId: string): void;
  /** Read the Tasks again now, so the row shows what the verb did. */
  refresh?(): void;
}

const TEAM = statusSaid("the team-up");
const LOOP = statusSaid("the loop");

/** Method → what its reply says. */
const SAID: Readonly<Record<string, (reply: unknown) => string>> = {
  "teamup.run": runSaid,
  "teamup.pause": TEAM,
  "teamup.resume": TEAM,
  "teamup.cancel": TEAM,
  "teamup.tailor": tailorSaid,
  "teamup.spawn_agent_session": talkSaid,
  "loops.pause": LOOP,
  "loops.resume": LOOP,
  "loops.stop": LOOP,
  "team.plan_cancel": cancelSaid,
};

function failure(method: string, err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return `${method} failed: ${(message.split("\n")[0] ?? "").trim()}`;
}

function sessionOf(reply: unknown): string {
  const id = typeof reply === "object" && reply !== null ? (reply as { session_id?: unknown }).session_id : undefined;
  return typeof id === "string" ? id : "";
}

/** Whether `command` is one of this module's. */
export function isTeamVerb(command: VerbCommand): command is Extract<VerbCommand, { kind: "rpc" }> {
  return command.kind === "rpc" && Object.hasOwn(SAID, command.method);
}

/**
 * Run a team, loop or plan-run RPC: `command.done` at once (what was asked:
 * a plan's cancel answers only when the run has settled), then what the
 * reply says, or `<method> failed: <why>`. `talk` then switches to the
 * session the reply names. False, and nothing done, for any other command.
 */
export function runTeamVerb(command: VerbCommand, port: TeamVerbPort): boolean {
  if (!isTeamVerb(command)) return false;
  const { method, params, done } = command;
  port.toast(done);
  port.request(method, params).then(
    (reply) => {
      port.toast((SAID[method] as (reply: unknown) => string)(reply));
      port.refresh?.();
      if (method === "teamup.spawn_agent_session" && sessionOf(reply) !== "") port.openSession?.(sessionOf(reply));
    },
    (err: unknown) => port.toast(failure(method, err)),
  );
  return true;
}
