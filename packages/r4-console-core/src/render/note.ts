/**
 * What a closed turn did, read from its blocks (2026-12-25): a note of the
 * session (a team started, the sandbox is off: `project/notes.ts`) is a turn
 * no user started and in which nothing ran, and a message without a reply is
 * not a success. Both used to end in `└ ✓`.
 */

import { blockDisplayKind, turnsOf } from "../view/selectors";
import type { Turn } from "../view/types";
import type { RenderCtx } from "./context";

/** Blocks that say something about a turn and are not its work. */
const SAID_BESIDE: ReadonlySet<string> = new Set(["notice", "context", "error"]);

/** The turn answered, called a tool, asked, started something, or spent
 * tokens. */
export function hasWork(turn: Pick<Turn, "blocks" | "usage">): boolean {
  return turn.usage !== undefined || turn.blocks.some((block) => !SAID_BESIDE.has(blockDisplayKind(block)));
}

/** A closed turn without a user line and without work: a note. One that
 * failed or was stopped is not: its end is news. */
export function isNoteTurn(turn: Pick<Turn, "user" | "status" | "blocks" | "attachments" | "usage">): boolean {
  return turn.status === "done" && turn.user === "" && (turn.attachments?.length ?? 0) === 0 && !hasWork(turn);
}

/** Nobody has talked in this session yet: no turn, or notes only. */
export function isIdleThread(ctx: RenderCtx): boolean {
  return ctx.ui.taskId === undefined && turnsOf(ctx.view).every(isNoteTurn);
}
