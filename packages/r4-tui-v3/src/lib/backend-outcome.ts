/**
 * The outcome of a pane action, shown where the action was started (UX
 * review 2026-12-30, tui-classic-rubric-06): "Stopping endpoint …" used to
 * stay on screen for ever, the result went only to the F9 tray and an
 * unnamed counter in the status bar.
 *
 * One action is one transcript notice and one pane feedback text, replaced
 * in place: progress → "… stopped." or the failure in plain words (D6: what
 * failed, one next step this console has, the raw text second).
 */

import { actions } from "../stores";
import { requestBackendPoll } from "../hooks/useBackend";
import { actionNoticeKey, sayAction } from "./confirm-action";
import { ACTIVITY_LOG_NAME } from "./activity-tabs";
import { errorDetail, plainError } from "./error-words";

export interface BackendResult {
  ok: boolean;
  message: string;
}

export interface ActionWords {
  /** The action's key (the same one its confirmation used). */
  key: string;
  /** While it runs: "Stopping endpoint X (id)…". */
  doing: string;
  /** When it worked: "Endpoint X (id) stopped." */
  done: string;
  /** What was tried, starting the failure sentence: "Stopping endpoint X (id)". */
  what: string;
  /** The next step when the failure is of no known kind: "Press s to try again." */
  retry: string;
}

/** A failed action in plain words: [headline, raw detail]. */
export function failureWords(words: ActionWords, raw: string): { headline: string; detail: string } {
  const plain = plainError(raw, words.what);
  return { headline: `${plain.sentence} ${plain.next || words.retry}`, detail: plain.detail };
}

function sayFailure(words: ActionWords, raw: string): void {
  const { headline, detail } = failureWords(words, raw);
  actions.setSpaceFeedback(detail ? `${headline} Raw error: transcript and ${ACTIVITY_LOG_NAME} (F9).` : headline);
  actions.upsertSystemNotice(actionNoticeKey(words.key), detail ? `✗ ${headline}\n  details: ${detail}` : `✗ ${headline}`);
}

/**
 * Run a backend action and say how it ended. Returns true when it worked.
 * `op` answers `{ok, message}` (stores `runBackendAction`) or throws.
 */
export async function runPaneAction(words: ActionWords, op: () => Promise<BackendResult>): Promise<boolean> {
  sayAction(words.key, words.doing);
  let result: BackendResult;
  try {
    result = await op();
  } catch (err) {
    result = { ok: false, message: errorDetail(err) };
  }
  if (!result.ok) {
    sayFailure(words, result.message);
    return false;
  }
  sayAction(words.key, words.done);
  requestBackendPoll();
  return true;
}
