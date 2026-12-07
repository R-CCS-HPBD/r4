/**
 * The actions of a picker row (`.` with an empty filter; shell2 parity O1,
 * O2, 2026-12-04): a UMRS job row offers stop, retry and logs; an endpoint
 * row offers stop. The classic Work pane had them (`x`, `R`, `l`) and the
 * classic `/endpoint down` picker; shell2's Compute page had none.
 *
 * Pure: a row in, the rows of the "Actions" page out; an action row's id
 * back to what it does. Stopping an endpoint shuts its model down for
 * everyone who uses it, so its row says so and choosing it is the explicit
 * confirmation (the classic picker's confirm step).
 */

import type { PickerGroup, PickerItem } from "./types";

export const ACTION_GROUPS: readonly PickerGroup[] = [{ key: "actions", title: "Actions" }];
export const ACTIONS_EMPTY = "this row has no action";

/** The slash commands an action dispatches (the classic ones). */
export const ACTION_SLASH = {
  "jobs:stop": "/job cancel",
  "jobs:retry": "/job retry",
  "endpoints:stop": "/endpoint down",
} as const;

export type RowAction =
  | { kind: "slash"; command: string; done: string }
  | { kind: "view"; verb: "logs"; taskId: string };

const TITLES: Readonly<Record<string, (id: string) => string>> = {
  "jobs:stop": (id) => `stop job ${id}`,
  "jobs:retry": (id) => `retry job ${id}`,
  "jobs:logs": (id) => `logs of job ${id} (attempts, traces)`,
  "endpoints:stop": (id) => `stop endpoint ${id}`,
};

/** The right column of an action row: the verb, or what confirming does. */
const RIGHTS: Readonly<Record<string, string>> = { "endpoints:stop": "enter confirms: its model goes down" };

function split(rowId: string): { group: string; id: string } {
  const colon = rowId.indexOf(":");
  return colon < 0 ? { group: "", id: rowId } : { group: rowId.slice(0, colon), id: rowId.slice(colon + 1) };
}

/** The rows of the Actions page for `row`: `actions:<group>:<verb>:<id>`. */
export function rowActionItems(row: PickerItem): PickerItem[] {
  const { group, id } = split(row.id);
  return (row.actions ?? [])
    .map((verb) => ({ key: `${group}:${verb}`, verb }))
    .filter(({ key }) => Object.hasOwn(TITLES, key))
    .map(({ key, verb }) => ({ id: `actions:${key}:${id}`, group: "actions", title: TITLES[key]!(id), detail: "", right: RIGHTS[key] ?? verb }));
}

/** What an action row does, or null for an id that is not one. */
export function rowActionOf(actionId: string): RowAction | null {
  const match = /^actions:([a-z]+):([a-z]+):(.+)$/u.exec(actionId);
  if (match === null) return null;
  const [, group, verb, id] = match as unknown as [string, string, string, string];
  const key = `${group}:${verb}`;
  if (key === "jobs:logs") return { kind: "view", verb: "logs", taskId: `job:${id}` };
  if (!Object.hasOwn(ACTION_SLASH, key)) return null;
  const command = `${ACTION_SLASH[key as keyof typeof ACTION_SLASH]} ${id}`;
  return { kind: "slash", command, done: `${command}: sent` };
}
