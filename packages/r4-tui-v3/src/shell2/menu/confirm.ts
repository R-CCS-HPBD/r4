/**
 * What is asked before a verb that cannot be taken back (2026-12-25). One
 * table for Tasks, the viewers, Sessions and the pages, keyed by the call
 * the verb makes, so the same call asks the same question everywhere:
 * before, a run's stop asked in its viewer and ran at once from Tasks.
 *
 * The question is a second menu: `no, leave it` first and chosen, then the
 * verb again (`confirm:<id>`). So Enter alone never ends anything, as on the
 * pages (`pages/row-actions.ts`); yes is the verb's letter once more, or
 * Down and Enter. Pure.
 */

import { openMenu } from "./model";
import type { MenuState, MenuVerb, VerbCommand } from "./types";

/** The id of a confirmed verb in the second menu is the verb's id after this. */
export const CONFIRM_PREFIX = "confirm:";
/** The way out of a question. */
export const KEEP_ID = "keep";
export const KEEP_LABEL = "no, leave it";
/** The thing a menu named is gone, or is another one by now. */
export const THAT_CHANGED = "that changed: open the menu again";

/** A gate's `workflow.approve_gate` with `approved: false`. */
export const REJECT_GATE = "workflow.approve_gate:reject";

/** The call → its question. A question is a menu's title, one row cut at
 * the column's edge: at most 36 columns (`viewers/run-verbs.ts`
 * `CONFIRM_MAX`), and it names no id (the row under it does). */
export const QUESTIONS = {
  "workflow.cancel": "stop this run? it cannot be resumed",
  [REJECT_GATE]: "reject the gate? the run fails there",
  "/job cancel": "stop this job?",
  // A job the agent started in this session: `stop_job` ends its process.
  stop_job: "stop this job? its process is ended",
  "/endpoint down": "stop it? its model goes down for all",
  "teamup.cancel": "stop this team-up?",
  // It is saved on the server and replaces the prompts the roles have.
  "teamup.tailor": "rewrite the prompts of every role?",
  "team.plan_cancel": "stop this plan run?",
  "loops.stop": "stop this loop?",
  "session.venue_stop": "stop the remote session?",
  "session.archive": "archive this session?",
} as const satisfies Readonly<Record<string, string>>;

/** The question before `call` (an RPC method, or a slash command without
 * its id); undefined: it runs at once. */
export function questionOf(call: string): string | undefined {
  return Object.hasOwn(QUESTIONS, call) ? QUESTIONS[call as keyof typeof QUESTIONS] : undefined;
}

/** The question before a Task's verb. */
export function commandQuestion(command: VerbCommand): string | undefined {
  if (command.kind === "adapter") return command.action === "cancelJob" ? questionOf("/job cancel") : undefined;
  if (command.kind !== "rpc") return undefined;
  return questionOf(command.flags?.approved === false ? REJECT_GATE : command.method);
}

/** The two answers of a question about `verb`, the harmless one first. */
export function confirmVerbs(verb: MenuVerb): MenuVerb[] {
  return [
    { id: KEEP_ID, label: KEEP_LABEL },
    { id: `${CONFIRM_PREFIX}${verb.id}`, label: verb.label },
  ];
}

/** The menu that asks `question` about `verb`. */
export function confirmMenu(question: string, verb: MenuVerb): MenuState {
  return openMenu(question, confirmVerbs(verb)) as MenuState;
}

/** The verb an item id stands for, and whether it is the answer yes. */
export function answeredVerb(id: string): { id: string; confirmed: boolean } {
  return id.startsWith(CONFIRM_PREFIX) ? { id: id.slice(CONFIRM_PREFIX.length), confirmed: true } : { id, confirmed: false };
}

/** The menu is a question, not a list of verbs. */
export function isQuestion(items: readonly MenuVerb[]): boolean {
  return items.some((item) => item.id === KEEP_ID);
}
