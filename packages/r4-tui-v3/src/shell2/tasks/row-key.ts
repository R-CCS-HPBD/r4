/**
 * The key of one row of the Tasks list: what the cursor and the fold
 * overrides hold on to while the list changes under them (lane UX-S4).
 */

import type { TaskRowRef } from "../../../../r4-console-core/src/tasks/index";

/** `ask:<sid>:<ask id>` for a row under Needs you, `task:<sid>:<task id>`
 * for a row under Running or Done. A Task listed under Needs you (its Ask)
 * and under Running (itself) has two keys: they are two rows. */
export function rowKey(ref: TaskRowRef): string {
  return ref.section === "needs" ? `ask:${ref.sid}:${ref.ask.id}` : `task:${ref.sid}:${ref.node.task.id}`;
}
