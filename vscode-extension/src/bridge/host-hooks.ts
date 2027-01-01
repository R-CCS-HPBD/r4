/**
 * The editor hooks every bridge host gets (ADR-103 D-5): the sidebar agent
 * view and each chat tab build their host with these.
 */

import * as os from "node:os";
import * as vscode from "vscode";

import { ensureWorkspaceIndex, workspaceFiles } from "../../../packages/r4-tui-v3/src/lib/mention-scan";
import type { HostHooks } from "./bridge-agent-host";
import { openChangeDiff, openTextTab } from "./editor-hooks";
import { NodeShellRunner } from "./shell-runner";
import { pickModel, pickPrompt, pickRemoteSource, pickVenue } from "./source-picker";
import { pickWebAccess } from "./web-access-picker";

/** The first workspace folder (the bridge's `--fs-root`), else home. */
export function hostWorkspace(): string {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? os.homedir();
}

export function createHostHooks(onPrompt: (text: string) => void): HostHooks {
  const workspace = hostWorkspace();
  ensureWorkspaceIndex(workspace); // warm the `@` index before the first mention
  return {
    onPrompt,
    completionBellEnabled: () => vscode.workspace.getConfiguration("r4").get<boolean>("completionBell", true),
    completionAttention: async () => {
      await vscode.window.showInformationMessage("R4: turn complete.");
    },
    shell: new NodeShellRunner(workspace),
    openDocument: openTextTab,
    openDiff: openChangeDiff,
    confirm: async (message, action) =>
      (await vscode.window.showWarningMessage(message, { modal: true }, action)) === action,
    workspaceFiles: () => {
      ensureWorkspaceIndex(workspace);
      return workspaceFiles();
    },
    pickWebAccess,
    pickSource: pickRemoteSource,
    pickVenue,
    pickPrompt,
    pickModel,
    addSource: () => vscode.commands.executeCommand("r4.addSource"),
    login: () => vscode.commands.executeCommand("r4.login"),
    openPalette: () => vscode.commands.executeCommand("workbench.action.quickOpen", ">R4: "),
    openKeybindings: () => vscode.commands.executeCommand("workbench.action.openGlobalKeybindings"),
    openSettings: () => vscode.commands.executeCommand("workbench.action.openSettings", "@ext:mnagaso.r4-platform"),
    statusline: async (command) => {
      const configuration = vscode.workspace.getConfiguration("r4");
      if (command === undefined) return configuration.get<string>("statusline.command", "");
      const value = command.trim();
      await configuration.update("statusline.command", value, vscode.ConfigurationTarget.Global);
      return value;
    },
    openCodeview: () => vscode.commands.executeCommand("workbench.view.scm"),
    openTerminal: () => vscode.commands.executeCommand("r4.openConsole"),
    switchSource: (name) => vscode.commands.executeCommand("r4.switchSource", name),
    openTab: (sessionId) => vscode.commands.executeCommand("r4.tab.open", sessionId),
    tabCommand: (args) => vscode.commands.executeCommand("r4.tab.command", args),
  };
}
