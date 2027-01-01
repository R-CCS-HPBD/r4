/**
 * Copies a row's words (tree-rows.ts) onto a `vscode.TreeItem`, and tells
 * the status bar item how a list load went, so it does not lag one poll
 * behind the lists (review 2026-12-30).
 */

import * as vscode from "vscode";
import { currentServerName, type SourceAuth } from "../current-source";
import { errorRow, loadProblem, type RowSpec } from "./tree-rows";

export function applyRow<T extends vscode.TreeItem>(item: T, spec: RowSpec): T {
  item.description = spec.description;
  item.tooltip = spec.tooltip;
  item.contextValue = spec.contextValue;
  item.accessibilityInformation = { label: spec.accessibleLabel };
  if (spec.icon) item.iconPath = new vscode.ThemeIcon(spec.icon);
  if (spec.command) item.command = { ...spec.command, arguments: [item] };
  return item;
}

/** How one list load ended: `status` is the server's answer when it failed with one. */
export interface LoadOutcome {
  ok: boolean;
  status?: number;
}

export type LoadListener = (outcome: LoadOutcome) => void;

export function loadFailed(err: unknown): LoadOutcome {
  return { ok: false, status: loadProblem(err).status };
}

/** Says the name of the server in use, as the status bar item does. */
export type ServerNamer = () => Promise<string>;

export function serverNamer(auth: SourceAuth | undefined): ServerNamer | undefined {
  return auth ? () => currentServerName(auth) : undefined;
}

/**
 * The error row of a list loaded from the server in use, naming it as the
 * status bar item does (one screen said "fixture" and "the R4 server").
 */
export async function namedErrorRow(view: string, what: string, err: unknown, where?: ServerNamer): Promise<RowSpec> {
  const name = where ? await where().catch(() => undefined) : undefined;
  return errorRow(view, what, err, name);
}
