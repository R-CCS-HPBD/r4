/**
 * The session's Thread as plain text, turn by turn (lane UX-S7). Pure. The
 * rows are the core renderer's own, so a finished session prints the
 * Thread rows of the text goldens
 * (packages/r4-console-core/tests/golden/thread).
 *
 * TASK ux-s7-02 implements `plainTurns`; the doc comment is the spec.
 */

import { makeCtx, placed, rowText, turnRows, userLines } from "../../../../r4-console-core/src/render/index";
import type { ThreadUi } from "../../../../r4-console-core/src/render/index";
import { turnsOf } from "../../../../r4-console-core/src/view/index";
import type { SessionView } from "../../../../r4-console-core/src/view/index";
import type { PlainTurn } from "./types";

/**
 * Every turn of the session's own Thread (`turnsOf(view)`, no Task id),
 * oldest first, one `PlainTurn` each.
 *
 * The render context is `makeCtx(view, width, ctxUi)` where `ctxUi` is
 * `ui` with `reducedMotion: true` (plain mode never spins) and with
 * `height`, `taskId`, `focus` and `answering` removed. Everything else of
 * `ui` (`now`, `ascii`, `detail`, `expand`, `tzOffsetMin`) is kept.
 *
 * For the turn at index `i` (`previous` = the turn at `i - 1`, undefined
 * for the first):
 * - `lines`: `turnRows(turn, ctx, previous).map(rowText)`, each with its
 *   trailing blanks removed (`trimEnd`).
 * - `userCount`: `placed(userLines(turn, ctx, previous), ctx, { lead: 0 }).length`
 *   (the rows `turnRows` starts with).
 * - `id`, `status`: the turn's.
 *
 * All of `makeCtx`, `turnRows`, `userLines`, `placed`, `rowText` come from
 * `../../../../r4-console-core/src/render/index`; `turnsOf` from
 * `../../../../r4-console-core/src/view/index`.
 *
 * Joined with one empty line between two turns, the `lines` of a finished
 * session are exactly the Thread rows of `renderLines(view, width, ui)`
 * (rows with `region === "thread"`), trimmed the same way.
 */
export function plainTurns(view: SessionView, width: number, ui: ThreadUi = {}): PlainTurn[] {
  const { height: _height, taskId: _taskId, focus: _focus, answering: _answering, ...rest } = ui;
  const ctx = makeCtx(view, width, { ...rest, reducedMotion: true });
  const turns = turnsOf(view);
  return turns.map((turn, index) => {
    const previous = turns[index - 1];
    return {
      id: turn.id,
      status: turn.status,
      lines: turnRows(turn, ctx, previous).map((row) => rowText(row).trimEnd()),
      userCount: placed(userLines(turn, ctx, previous), ctx, { lead: 0 }).length,
    };
  });
}
