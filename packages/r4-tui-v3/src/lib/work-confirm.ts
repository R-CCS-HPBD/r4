/**
 * Work pane: the verbs that end a run or start one ask first (UX review
 * 2026-12-30, decision D5), with the same question form as the
 * Infrastructure pane (lib/confirm-action.ts): the row is named in full
 * and the effect is said. `c` on a job, team or plan row, `x` on a loop
 * row and `t` on a workflow that needs no values used to act at once.
 */

import { sayAction, type ConfirmRequest } from "./confirm-action";
import { plainError } from "./error-words";

export interface WorkAsk {
  key: string;
  question: string;
  effect: string;
  yes: string;
  no: string;
  kept: string;
  /** While the request is on its way. */
  doing: string;
  /** After it was sent; the action's own line in the transcript says how it ended. */
  sent: string;
}

/** The confirmation of a Work-pane verb: `run` under the pane's busy flag,
 * with the progress said where the verb was pressed. */
export function workConfirm(ask: WorkAsk, run: () => Promise<unknown>, busy: (on: boolean) => void): ConfirmRequest {
  return {
    key: ask.key,
    question: ask.question,
    effect: ask.effect,
    yes: ask.yes,
    no: ask.no,
    kept: ask.kept,
    home: "work",
    run: async () => {
      busy(true);
      sayAction(ask.key, ask.doing);
      try {
        await run();
        sayAction(ask.key, ask.sent);
      } catch (err) {
        // Not "was sent": the request did not go out (D6: what failed,
        // the raw detail second).
        sayAction(ask.key, failedText(ask, err));
      } finally {
        busy(false);
      }
    },
  };
}

/** "Cancelling team run X failed. <next step> (<raw detail>)". */
export function failedText(ask: WorkAsk, err: unknown): string {
  const plain = plainError(err, ask.doing.replace(/…$/, ""));
  return [`✗ ${plain.sentence}`, plain.next, plain.detail ? `(${plain.detail})` : ""].filter(Boolean).join(" ");
}

const RESULT_FOLLOWS = "Its result is the next line in the transcript.";

export function teamCancelAsk(sessionId: string, label: string): WorkAsk {
  return {
    key: `cancel-team:${sessionId}`,
    question: `Cancel team run ${sessionId} (${label})?`,
    effect: "Its agents stop and the run ends.",
    yes: "cancel the run",
    no: "let it run",
    kept: `Team run ${sessionId} was not cancelled.`,
    doing: `Cancelling team run ${sessionId}…`,
    sent: `Cancel of team run ${sessionId} was sent. ${RESULT_FOLLOWS}`,
  };
}

export function planCancelAsk(runId: string, label: string): WorkAsk {
  return {
    key: `cancel-plan:${runId}`,
    question: `Cancel plan run ${runId} (${label})?`,
    effect: "Its agents stop and the run ends.",
    yes: "cancel the run",
    no: "let it run",
    kept: `Plan run ${runId} was not cancelled.`,
    doing: `Cancelling plan run ${runId}…`,
    sent: `Cancel of plan run ${runId} was sent. ${RESULT_FOLLOWS}`,
  };
}

export function loopStopAsk(loopId: string, label: string): WorkAsk {
  return {
    key: `stop-loop:${loopId}`,
    question: `Stop loop ${loopId} (${label})?`,
    effect: "It ends after the step that is running; later iterations do not start.",
    yes: "stop the loop",
    no: "let it run",
    kept: `Loop ${loopId} was not stopped.`,
    doing: `Stopping loop ${loopId}…`,
    sent: `Stop of loop ${loopId} was sent. ${RESULT_FOLLOWS}`,
  };
}

/** `c` on an execution row of the /workflow overlay, and `x` in the run
 * overlay (2027-01-01). */
export function executionCancelAsk(executionId: string, workflow: string): WorkAsk {
  return {
    key: `cancel-execution:${executionId}`,
    question: `Cancel workflow run ${executionId} (${workflow})?`,
    effect: "Its steps stop and the run ends; it cannot be resumed.",
    yes: "cancel the run",
    no: "let it run",
    kept: `Workflow run ${executionId} was not cancelled.`,
    doing: `Cancelling workflow run ${executionId}…`,
    sent: `Cancel of workflow run ${executionId} was sent. ${RESULT_FOLLOWS}`,
  };
}

export function workflowRunAsk(label: string): WorkAsk {
  return {
    key: `run-workflow:${label}`,
    question: `Start a run of workflow ${label}?`,
    effect: "It runs on the platform now, with no values to fill in.",
    yes: "start the run",
    no: "do not start it",
    kept: `Workflow ${label} was not started.`,
    doing: `Starting a run of workflow ${label}…`,
    sent: `Run of workflow ${label} was requested. ${RESULT_FOLLOWS}`,
  };
}
