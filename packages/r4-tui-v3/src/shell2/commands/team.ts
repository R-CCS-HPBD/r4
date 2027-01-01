/**
 * `/teamup status <id>` (audit slash.md A24, teams TEAM-11, 2026-12-24).
 * The frozen command answers into the classic Work pane's team section,
 * which shell2 does not draw: typed here, it printed nothing. In shell2 a
 * team is a Task: its status is read (the runtime adopts a status read as
 * a Task, so a team this console did not start is one too) and the Task
 * shown.
 */

import { taskIds } from "../../../../r4-console-core/src/tasks/index";
import { failedMark } from "../settings/active";

export interface TeamPort {
  /** shell2's bridge through the runtime: the reply is folded into Tasks. */
  request(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<unknown>;
  /** Show a Task of the session on screen. */
  openTask(taskId: string): void;
  toast(text: string): void;
}

export const TEAM_STATUS_TIMEOUT_MS = 15_000;

export async function openTeamTask(port: TeamPort, id: string): Promise<void> {
  try {
    await port.request("teamup.status", { session_id: id }, TEAM_STATUS_TIMEOUT_MS);
  } catch (error) {
    const why = (error instanceof Error ? error.message : String(error)).split("\n")[0] ?? "";
    return port.toast(`${failedMark()} /teamup status ${id}: ${why}`);
  }
  port.openTask(taskIds.teamup(id));
}
