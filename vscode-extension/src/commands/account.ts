/**
 * The `R4 account` menu a click on the status bar item opens, and the
 * source list of "R4: Switch Source" (review 2026-12-30): one place says
 * who is signed in and to what, and the source in use is marked.
 */

import * as vscode from "vscode";
import type { AuthManager } from "../auth";
import { currentSourceName } from "../current-source";
import {
  accountMenuItems,
  sourceMenuItems,
  type AccountAction,
  type AccountMenuItem,
  type Reach,
} from "../status-bar-state";
import { RETRY_COMMAND } from "../views/tree-rows";

type MenuPick = vscode.QuickPickItem & { row?: AccountMenuItem };

function toPick(row: AccountMenuItem): MenuPick {
  if (row.action === "separator") return { label: "", kind: vscode.QuickPickItemKind.Separator };
  return { label: row.label, description: row.description, row };
}

const ACTION_COMMANDS: Record<Exclude<AccountAction, "switch">, string> = {
  retry: RETRY_COMMAND,
  login: "r4.login",
  logout: "r4.logout",
};

async function runRow(row: AccountMenuItem): Promise<void> {
  if (row.action === "separator" || row.current) return;
  if (row.action === "switch") {
    await vscode.commands.executeCommand("r4.switchSource", row.source);
    return;
  }
  await vscode.commands.executeCommand(ACTION_COMMANDS[row.action]);
}

export interface AccountMenuDeps {
  auth: AuthManager;
  /** What the status bar item says now, and how the server answered last. */
  status: () => { summary: string; reach: Reach | undefined; signedIn: boolean };
}

export async function showAccountMenu(deps: AccountMenuDeps): Promise<void> {
  const status = deps.status();
  const current = await currentSourceName(deps.auth);
  const rows = accountMenuItems(deps.auth.listPlatformSources(), current, status.reach, status.signedIn);
  const picked = await vscode.window.showQuickPick(rows.map(toPick), {
    title: "R4 account",
    placeHolder: status.summary.replace(/ Click .*$/, "") || "Choose a source, or sign in again",
  });
  if (picked?.row) await runRow(picked.row);
}

/** The source to switch to: the one asked for by name, else picked from the list (the current one first, marked). */
export async function selectSwitchSourceName(auth: AuthManager, name?: string): Promise<string | undefined> {
  const sources = auth.listPlatformSources();
  if (sources.length === 0) {
    void vscode.window.showInformationMessage(
      "R4: No platform sources found. Add one with: r4 source add <name> --url <url> --kind platform",
    );
    return undefined;
  }
  const requestedName = name?.trim();
  if (requestedName && !sources.some((source) => source.name === requestedName)) {
    void vscode.window.showErrorMessage(`R4: Unknown platform source: ${requestedName}`);
    return undefined;
  }
  if (requestedName) return requestedName;

  const accountName = await auth.getAccountName();
  const rows = sourceMenuItems(sources, await currentSourceName(auth));
  const pick = await vscode.window.showQuickPick(rows.map(toPick), {
    title: "Switch R4 Source",
    placeHolder: accountName ? `Signed in as ${accountName}` : "Which source?",
  });
  return pick?.row?.source;
}

export function registerAccountCommands(deps: AccountMenuDeps): vscode.Disposable[] {
  return [vscode.commands.registerCommand("r4.account", () => showAccountMenu(deps))];
}
