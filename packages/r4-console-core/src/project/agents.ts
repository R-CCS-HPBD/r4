/**
 * Sub-agents on the parent's wire: `agent_spawn` and `agent_result`.
 *
 * A spawn is one Task (`kind: "agent"`, id = the wire's `agent_id`) and one
 * task block in the turn that started it. The block outlives the turn: a
 * background agent's result may arrive after the parent turn closed.
 * Lineage: a spawn seen in a sub-agent's own log hangs under that
 * sub-agent's Task; `parent_agent_id` is used when it names a known Task
 * (the lead agent of a session is not a Task).
 */

import type { BlockEndState, TaskState } from "../view/types";
import { type Rec } from "../view/fields";
import { type Projection, type Thread, count, emit, firstLine, own, text } from "./state";
import { endText, ensureTurn } from "./turn";

function parentOf(p: Projection, thread: Thread, data: Rec): string | undefined {
  if (thread.taskId) return thread.taskId;
  const parent = text(data.parent_agent_id);
  return own(p.tasks, parent) ? parent : undefined;
}

/** A follow-up message to a finished agent: the same Task runs again. */
function respawn(p: Projection, at: number, taskId: string, blockId: string | null): void {
  emit(p, at, "task.upsert", { task: { id: taskId, state: "running", endedAt: null } });
  if (blockId) emit(p, at, "block.patch", { blockId, patch: { state: "running" } });
}

export function agentSpawn(p: Projection, thread: Thread, at: number, data: Rec, message: string): void {
  const taskId = text(data.agent_id);
  if (taskId === "") return;
  const child = text(data.child_session_id);
  if (child) p.taskOfChild[child] = taskId;
  const known = own(p.tasks, taskId);
  if (known) {
    respawn(p, at, taskId, known.blockId);
    return;
  }
  const title = firstLine(text(data.task) || message);
  const task: Rec = { id: taskId, kind: "agent", title, state: "running", startedAt: at, steerable: false };
  const parentId = parentOf(p, thread, data);
  if (parentId) task.parentId = parentId;
  emit(p, at, "task.upsert", { task });
  const turnId = ensureTurn(p, thread, at);
  endText(p, thread, at);
  const blockId = `${turnId}:task:${taskId}`;
  emit(p, at, "block.add", { block: { id: blockId, turnId, kind: "task", summary: title, ref: { taskId } } });
  p.tasks[taskId] = { blockId, startedAt: at };
}

const RESULT_STATES: Readonly<Record<string, [TaskState, BlockEndState]>> = {
  completed: ["done", "ok"],
  cancelled: ["stopped", "stopped"],
};

/** `duration_ms` is the one duration the wire measures: the Task ends that
 * long after it started, whenever the line itself arrived. */
function endedAt(startedAt: number | undefined, at: number, data: Rec): number {
  const duration = count(data.duration_ms);
  return startedAt !== undefined && duration > 0 ? startedAt + duration : at;
}

export function agentResult(p: Projection, at: number, data: Rec, message: string): void {
  const taskId = text(data.agent_id);
  if (taskId === "") return;
  const track = own(p.tasks, taskId);
  const [taskState, blockState] = own(RESULT_STATES, text(data.status)) ?? ["failed", "failed"];
  const said = text(data.result_preview) || text(data.error) || message;
  const task: Rec = { id: taskId, kind: "agent", state: taskState, endedAt: endedAt(track?.startedAt, at, data) };
  if (said) task.activity = firstLine(said);
  emit(p, at, "task.upsert", { task });
  if (!track?.blockId) return;
  const patch: Rec = said ? { body: said } : {};
  emit(p, at, "block.close", { blockId: track.blockId, state: blockState, patch });
}
