/**
 * What the inbox shows of a session that is open in this console, read
 * from its folded view (task s5-02). Pure.
 */

import { sessionAttention } from "../../../../r4-console-core/src/tasks/index";
import { type SessionView, openAsks, tableGet } from "../../../../r4-console-core/src/view/index";
import { oneLine } from "./entry";
import type { LiveSession } from "./types";

function askerTitle(view: SessionView, taskId: string | undefined): string {
  if (taskId === undefined) return "";
  const task = tableGet(view.tasks, taskId);
  return task === undefined ? "" : oneLine(task.title);
}

/**
 * The facts of one open session.
 *
 * - `id`, `title`, `project`: `view.session` as it is.
 * - `running`, `needsYou`: the core's `sessionAttention(view)`
 *   (packages/r4-console-core/src/tasks/attention.ts). Do not count again.
 * - The oldest open Ask is the first of the core's `openAsks(view)` (it
 *   sorts by `openedAt`; ties keep arrival order).
 *   `question` is its `prompt` as one display-safe line (`oneLine` of
 *   ./entry); `askAt` is its `openedAt`; `askFrom` is the `title` of the
 *   Task its `taskId` names, as one line, and "" when the Ask has no
 *   `taskId` or the session has no such Task.
 * - With no open Ask: `question` "", `askFrom` "", `askAt` undefined.
 */
export function liveSession(view: SessionView): LiveSession {
  const { running, needsYou } = sessionAttention(view);
  const ask = openAsks(view)[0];
  return {
    id: view.session.id,
    title: view.session.title,
    project: view.session.project,
    running,
    needsYou,
    question: ask === undefined ? "" : oneLine(ask.prompt),
    askFrom: ask === undefined ? "" : askerTitle(view, ask.taskId),
    askAt: ask?.openedAt,
  };
}

/**
 * The open sessions of the inbox, in the order given. A view whose session
 * id is "" (no snapshot yet) or is in `skip` (the shell's boot-failure
 * placeholder) is left out.
 */
export function liveSessions(views: readonly SessionView[], skip: ReadonlySet<string> = new Set()): LiveSession[] {
  return views.filter((view) => view.session.id !== "" && !skip.has(view.session.id)).map(liveSession);
}
