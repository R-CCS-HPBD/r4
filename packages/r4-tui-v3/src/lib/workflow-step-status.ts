import type { WorkflowNodeStatus } from "../types";

/** UMRS's own step words (workflow_runner.py set_step): "succeeded" for a
 * finished step, "skipped" for one an earlier wave's failure never ran
 * (2026-10-24 review: only "completed" mapped, so real runs drew every
 * finished step as pending and the status-bar badge stayed at 0 done). */
const STEP_STATUS_MAP: ReadonlyArray<[WorkflowNodeStatus, Set<string>]> = [
  ["completed", new Set(["completed", "succeeded", "success", "ok", "done"])],
  ["running", new Set(["running", "in_progress", "started", "submitted"])],
  ["failed", new Set(["failed", "error"])],
  ["blocked", new Set(["blocked", "denied", "skipped"])],
  ["waiting", new Set(["paused", "waiting", "waiting_approval", "pending"])],
];

/** Step-record status → WorkflowNodeStatus. */
export function statusForStep(rawStatus: string | undefined): WorkflowNodeStatus {
  const s = (rawStatus ?? "").toLowerCase();
  for (const [status, set] of STEP_STATUS_MAP) {
    if (set.has(s)) return status;
  }
  return "pending";
}
