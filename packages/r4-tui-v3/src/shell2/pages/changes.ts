/**
 * The Changes page (audits D1, D2, slash A3, keys C27; 2026-12-24): the
 * files the session edited (`get_session_changes`) and the working tree's
 * changes as git has them (`git status --porcelain`, what the classic
 * `/codeview` listed), in one picker. Enter opens a row's diff in the diff
 * viewer; `.` offers revert (asked first) and the editor.
 *
 * Before, `/codeview` and `/git` answered with a toast and `/changes`
 * borrowed the classic overlay. Pure: replies in, rows out.
 *
 * Row ids: `session:<path>`, `git:<status letter>:<path>`. An action row:
 * `do:<verb>:<row id>`.
 */

import { plural } from "../../../../r4-console-core/src/render/index";
import { join, num, rowsUnder, text } from "./read";
import type { PickerGroup, PickerItem } from "./types";

export const CHANGES_GROUPS: readonly PickerGroup[] = [
  { key: "session", title: "Session edits" },
  { key: "git", title: "Working tree" },
];
export const CHANGES_EMPTY = "no changes: the session edited no file and the working tree is clean";

/** One working-tree change (`lib/git-changes.ts` `GitChange`). */
export interface TreeChange {
  path: string;
  status: string;
}

const STATUS_WORD: Readonly<Record<string, string>> = { A: "added", M: "modified", D: "deleted", R: "renamed", "?": "untracked" };

function counts(row: Record<string, unknown>): string {
  const inserted = num(row.inserted) ?? 0;
  const deleted = num(row.deleted) ?? 0;
  const edits = num(row.edits) ?? 0;
  return join([`+${inserted} -${deleted}`, edits > 0 ? plural(edits, "edit", "edits") : ""]);
}

function sessionRow(row: Record<string, unknown>): PickerItem {
  const path = text(row.path);
  const reverted = row.reverted === true;
  return {
    id: `session:${path}`,
    group: "session",
    title: path,
    detail: counts(row),
    right: reverted ? "reverted" : row.before_existed === false ? "new file" : "edited",
    // A reverted change has nothing left to revert.
    actions: reverted ? ["edit"] : ["revert", "edit"],
  };
}

/** `get_session_changes` → `{ changes: SessionChangeRow[] }`, in the order
 * sent; an entry without a path is skipped. */
export function sessionChangeItems(reply: unknown): PickerItem[] {
  return rowsUnder(reply, "changes")
    .map(sessionRow)
    .filter((item) => item.title !== "");
}

/** What a working-tree row offers: HEAD has no copy of an added file, so
 * it cannot be checked out; a deleted file cannot be edited. */
function treeActions(status: string): string[] {
  if (status === "A" || status === "?") return ["edit"];
  return status === "D" ? ["revert"] : ["revert", "edit"];
}

/** The working tree's changes; null (not a git work tree) gives none. */
export function treeChangeItems(changes: readonly TreeChange[] | null): PickerItem[] {
  return (changes ?? [])
    .filter((change) => change.path !== "")
    .map((change) => ({
      id: `git:${change.status}:${change.path}`,
      group: "git",
      title: change.path,
      detail: "",
      right: Object.hasOwn(STATUS_WORD, change.status) ? (STATUS_WORD[change.status] ?? "") : change.status,
      actions: treeActions(change.status),
    }));
}

export interface ChangeRef {
  source: "session" | "git";
  path: string;
  /** The git status letter; "" for a session edit. */
  status: string;
}

/** The change a row id names, or null. */
export function changeOf(id: string): ChangeRef | null {
  if (id.startsWith("session:")) return ref("session", id.slice("session:".length), "");
  const match = /^git:([^:]+):(.+)$/su.exec(id);
  return match === null ? null : ref("git", match[2] ?? "", match[1] ?? "");
}

function ref(source: ChangeRef["source"], path: string, status: string): ChangeRef | null {
  return path === "" ? null : { source, path, status };
}

export type ChangeVerb = "revert" | "edit";


/** The right column of a row that is asked first: choosing the row is the
 * confirmation (the classic `r` then `R`). Short, so the title stays
 * readable in the 45-column side column. */
export const CONFIRMS = "enter confirms";

/** What a revert does, after the title. */
const REVERT_DETAIL: Readonly<Record<ChangeRef["source"], string>> = {
  session: "to before the session",
  git: "to HEAD, edits lost",
};

function actionRow(verb: string, row: PickerItem, change: ChangeRef): PickerItem | null {
  if (verb !== "revert" && verb !== "edit") return null;
  const words = verb === "revert" ? { detail: REVERT_DETAIL[change.source], right: CONFIRMS } : { detail: "", right: "$EDITOR" };
  // The verb alone: the header names the file (`Actions <path>`), and a
  // long path would push the words out of the 45-column side column.
  return { id: `do:${verb}:${row.id}`, group: "actions", title: verb, ...words };
}

/** The Actions rows of a Changes row; [] for a row that is not one. */
export function changeActionItems(row: PickerItem): PickerItem[] {
  const change = changeOf(row.id);
  if (change === null) return [];
  return (row.actions ?? []).map((verb) => actionRow(verb, row, change)).filter((item): item is PickerItem => item !== null);
}

/** What an action row does, or null for an id that is not one of these. */
export function changeActionOf(actionId: string): { verb: ChangeVerb; change: ChangeRef } | null {
  const match = /^do:(revert|edit):(.+)$/su.exec(actionId);
  const change = match === null ? null : changeOf(match[2] ?? "");
  return match === null || change === null ? null : { verb: match[1] as ChangeVerb, change };
}

/** The toast of a `revert_session_change` reply. */
export function sessionRevertText(path: string, reply: unknown): string {
  const row = (typeof reply === "object" && reply !== null ? reply : {}) as Record<string, unknown>;
  if (row.reverted !== true) return `${path} was not reverted`;
  return row.deleted === true ? `reverted ${path}: the file the session made is removed` : `reverted ${path} to before the session`;
}
