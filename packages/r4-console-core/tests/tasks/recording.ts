/**
 * The store rows inside the fixture-bridge recordings of lane UX-F1
 * (`packages/r4-tui-v3/tests/pty-live/fixture-bridge/recordings`): real wire
 * shapes for a four-role team-up, a four-step workflow run and a background
 * sub-agent with lineage. The projection tests replay them instead of
 * running a bridge.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  type AgentSource,
  type TaskUpsert,
  type TeamSource,
  type WorkflowSource,
  changedUpserts,
  projectTeam,
  projectWorkflow,
} from "../../src/tasks";
import { applyOps, emptyViewState, sessionView } from "../../src/view";
import { Log, T0 } from "./helpers";

const RECORDINGS = resolve(import.meta.dir, "..", "..", "..", "r4-tui-v3", "tests", "pty-live", "fixture-bridge", "recordings");

/** The session id every recording uses. */
export const FX_SID = "fx-frozen";

interface Entry {
  t: number;
  dir: "in" | "out";
  line: Record<string, unknown>;
}

function entries(file: string): Entry[] {
  const text = readFileSync(resolve(RECORDINGS, file), "utf8");
  return text.split("\n").filter((row) => row.trim() !== "").map((row) => JSON.parse(row) as Entry);
}

/** One reply of the bridge: the method asked, the time, the result. */
export interface Reply {
  t: number;
  method: string;
  result: Record<string, unknown>;
}

/** The successful RPC replies of a recording, in order. */
export function replies(file: string): Reply[] {
  const methods = new Map<unknown, string>();
  const out: Reply[] = [];
  for (const entry of entries(file)) {
    if (entry.dir === "in") methods.set(entry.line.id, String(entry.line.method ?? ""));
    else if (entry.line.ok === true) out.push({ t: entry.t, method: methods.get(entry.line.id) ?? "", result: entry.line.result as Record<string, unknown> });
  }
  return out;
}

/** The legacy events of a recording by type, as `{ t, data }`. */
export function events(file: string, type: string): { t: number; data: Record<string, unknown> }[] {
  return entries(file)
    .map((entry) => ({ t: entry.t, event: entry.line.event as { type?: string; data?: Record<string, unknown> } | undefined }))
    .filter((row) => row.event?.type === type)
    .map((row) => ({ t: row.t, data: row.event?.data ?? {} }));
}

/** One poll of a store: when, and the payloads its rows project to. */
export interface Poll {
  t: number;
  tasks: TaskUpsert[];
}

/** Every team-up status and every workflow detail of `fx-work`, in order. */
export function fxWorkPolls(): Poll[] {
  return replies("fx-work.jsonl").flatMap((reply): Poll[] => {
    if (reply.method === "teamup.status") return [{ t: reply.t, tasks: projectTeam(reply.result as unknown as TeamSource) }];
    if (reply.method === "workflow.detail") return [{ t: reply.t, tasks: projectWorkflow(reply.result.execution as WorkflowSource) }];
    return [];
  });
}

/** The session as a console sees it live: every poll, only what changed. */
export function fxWorkLog(polls: readonly Poll[] = fxWorkPolls()): Log {
  const log = new Log(FX_SID, "fixture session");
  for (const poll of polls) {
    const view = sessionView(applyOps(emptyViewState(), log.ops), FX_SID);
    log.tasks(changedUpserts(view, poll.tasks), T0 + poll.t);
  }
  return log;
}

/** The background sub-agent of `fx-rich` as the agent store holds it after
 * its spawn (`running`) and after its result (`completed`). */
export function fxRichAgent(done: boolean): AgentSource {
  const spawn = events("fx-rich.jsonl", "agent_spawn")[0];
  const result = events("fx-rich.jsonl", "agent_result")[0];
  if (!spawn || !result) throw new Error("fx-rich has no sub-agent");
  const data = spawn.data as Record<string, string>;
  return {
    id: data.agent_id as string,
    role: "companion",
    goal: data.task,
    state: done ? String(result.data.status) : "running",
    currentTask: done ? String(result.data.result_preview) : data.task,
    createdAt: new Date(T0 + spawn.t).toISOString(),
    updatedAt: new Date(T0 + (done ? result.t : spawn.t)).toISOString(),
    sessionId: data.child_session_id,
    parentSessionId: data.parent_session_id,
    parentAgentId: data.parent_agent_id,
  };
}
