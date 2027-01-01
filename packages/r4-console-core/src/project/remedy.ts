/**
 * The registry remediation of an error row (2026-12-24, next-shell parity
 * row G17). It is not on the wire of a turn: the client asks for it
 * (`explain.match { message }`, as the classic error card does). It stays
 * in the one pipeline: what the client adds is an op of this projection,
 * with its number.
 */

import { type Rec, isRecord } from "../view/fields";
import type { ViewOp } from "../view/types";
import { type Projection, emit, text } from "./state";

export interface RemedyAsk {
  blockId: string;
  /** What `explain.match` reads: the error's head and its hint. */
  message: string;
}

function errorBlock(op: Rec): Rec | null {
  const block = op.op === "block.add" && isRecord(op.block) ? op.block : null;
  if (block?.kind !== "error") return null;
  // A bridge that exited has no registry to ask.
  return isRecord(block.error) && block.error.kind === "bridge_exit" ? null : block;
}

/** No more lookups than this for the ops of one line (a page of a
 * sub-agent's log can hold many error rows). */
export const REMEDY_MAX = 2;

/** The error rows among `ops` a client looks a remediation up for. */
export function remedyAsks(ops: readonly (ViewOp | Rec)[]): RemedyAsk[] {
  const asks = ops.flatMap((op) => {
    const block = errorBlock(op as Rec);
    const message = block ? [text(block.summary), text(block.body)].filter((part) => part !== "").join(" ") : "";
    return block && message !== "" ? [{ blockId: text(block.id), message }] : [];
  });
  return asks.slice(0, REMEDY_MAX);
}

/** `? R4-E-012: raise the quota in /settings (/explain)`: the classic card's
 * third line, from an `explain.match` reply; "" when nothing matched. */
export function remedyLine(reply: unknown): string {
  if (!isRecord(reply) || reply.found !== true) return "";
  const id = text(reply.error_id).trim();
  const remediation = text(reply.remediation).replace(/\s+/g, " ").trim();
  return id !== "" && remediation !== "" ? `? ${id}: ${remediation} (/explain)` : "";
}

/** The remediation as one more hint line of its error block. */
export function projectRemedy(projection: Projection, at: number, blockId: string, line: string): ViewOp[] {
  projection.out = [];
  if (line !== "") emit(projection, at, "block.patch", { blockId, append: `\n${line}` });
  return projection.out;
}
