/**
 * The session's Thread as plain text, turn by turn (lane UX-S7). Pure. The
 * rows are the core renderer's own, so a finished session prints the
 * Thread rows of the text goldens
 * (packages/r4-console-core/tests/golden/thread).
 *
 * TASK ux-s7-02 implements `plainTurns`; the doc comment is the spec.
 */

import {
  MARK,
  asciiRow,
  type Line,
  type RenderCtx,
  type ThreadUi,
  blockLines,
  line,
  makeCtx,
  placed,
  rowText,
  safeData,
  span,
  turnFooterId,
  turnFooterRow,
  turnRows,
  userLines,
} from "../../../../r4-console-core/src/render/index";
import { type Block, type SessionView, type Turn, blockDisplayKind, turnsOf } from "../../../../r4-console-core/src/view/index";
import type { PlainTurn, PlainTurnPart } from "./types";

const LIMITED_KINDS = new Set(["text", "tool"]);

/** The core's error row of an agent process that ended, written for the
 * full screen: `R4 bridge exited — enter restarts · /log details`
 * (`render/blocks.ts` `errorHead`). */
const FULL_SCREEN_EXIT = /R4 bridge exited( \([^)]*\))?\s+\S+\s+enter restarts\s+\S+\s+\/log details$/u;
/** What is true in plain mode, in the words the full screen uses for the
 * same state (`the local agent stopped`, never `bridge`): it has no
 * Enter-on-empty and no `/log`; a message sent after the agent stopped
 * starts it again (`runtime.ts` `enqueue`). UX review 2026-12-30,
 * rubric-18. */
export const PLAIN_EXIT = "the local agent stopped";
export const PLAIN_EXIT_NEXT = "The next message you send starts it again";

/** `R4 bridge exited (code 1) — enter restarts · /log details` → `the local
 * agent stopped (code 1). The next message you send starts it again`. */
function plainExit(text: string): string {
  return text.replace(FULL_SCREEN_EXIT, (_all, detail?: string) => `${PLAIN_EXIT}${detail ?? ""}. ${PLAIN_EXIT_NEXT}`);
}

/** The rows as text; in the ASCII set the marks too (2026-12-25). */
function textRows(rows: readonly Line[], ctx: RenderCtx): string[] {
  return rows.map((row) => plainExit(rowText(ctx.ui.ascii ? asciiRow(row) : row).trimEnd()));
}

function limitedPart(turn: Turn, ctx: RenderCtx): PlainTurnPart[] {
  if (ctx.view.session.detail !== "limited") return [];
  const rows = placed([line(span(`${MARK.note} limited detail (remote)`, "dim"))], ctx);
  return [{ id: `limited:${turn.id}`, lines: textRows(rows, ctx), settled: true }];
}

function blockPart(block: Block, ctx: RenderCtx): PlainTurnPart {
  return {
    id: block.id,
    lines: textRows(placed(blockLines(block, ctx), ctx), ctx),
    settled: block.state !== "running" && block.state !== "waiting",
  };
}

/** Blocks stay unfolded here even after the Turn closes. Folding several
 * already-printed tool rows into a new summary would repeat them in a pipe. */
function turnParts(source: Turn, ctx: RenderCtx): PlainTurnPart[] {
  const turn = safeData(source);
  const blocks = turn.blocks.filter((block) => ctx.view.session.detail !== "limited" || LIMITED_KINDS.has(blockDisplayKind(block)));
  return [
    ...limitedPart(turn, ctx),
    ...blocks.map((block) => blockPart(block, ctx)),
    {
      id: turnFooterId(turn),
      lines: textRows(placed(turnFooterRow(turn, ctx), ctx), ctx),
      settled: turn.status !== "running",
    },
  ];
}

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
 * - `parts`: the limited-detail note, visible blocks and footer as separately
 *   identified, unfolded rows; only settled parts print before the Turn ends.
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
      lines: textRows(turnRows(turn, ctx, previous), ctx),
      userCount: placed(userLines(turn, ctx, previous), ctx, { lead: 0 }).length,
      parts: turnParts(turn, ctx),
    };
  });
}
