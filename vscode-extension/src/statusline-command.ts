/**
 * The user-configured status line: run its shell command off the extension
 * host's event loop and render only the first stdout line in its own item.
 */

import { exec } from "node:child_process";
import * as vscode from "vscode";

export const STATUSLINE_MAX_CHARS = 60;
export const STATUSLINE_TIMEOUT_MS = 2_000;
const STATUSLINE_MAX_BUFFER = 64 * 1024;

/** The first stdout line, clipped like the console's status-line chip. */
export function firstStatuslineLine(stdout: string): string {
  const line = stdout.split("\n")[0]?.trim() ?? "";
  return line.length > STATUSLINE_MAX_CHARS
    ? `${line.slice(0, STATUSLINE_MAX_CHARS - 1)}…`
    : line;
}

/** Run one command; every failure is an empty status line, never stderr. */
export async function runStatuslineCommand(
  command: string,
  cwd: string,
  timeoutMs = STATUSLINE_TIMEOUT_MS,
): Promise<string> {
  try {
    const trimmed = command.trim();
    if (!trimmed) return "";
    const stdout = await new Promise<string>((resolve, reject) => {
      exec(
        trimmed,
        {
          cwd,
          encoding: "utf8",
          timeout: timeoutMs,
          maxBuffer: STATUSLINE_MAX_BUFFER,
          windowsHide: true,
        },
        (error, output) => error ? reject(error) : resolve(output),
      );
    });
    return firstStatuslineLine(stdout);
  } catch {
    return "";
  }
}

function configuredCommand(): string {
  return vscode.workspace.getConfiguration("r4").get<string>("statusline.command", "").trim();
}

function workingDirectory(): string {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();
}

/** Owns the non-account item and shares concurrent refreshes' one process. */
export class StatuslineCommand implements vscode.Disposable {
  private refreshing: Promise<void> | undefined;
  private disposed = false;
  private rendered = false;

  constructor(
    private readonly item: vscode.StatusBarItem,
    private readonly timeoutMs = STATUSLINE_TIMEOUT_MS,
  ) {}

  refresh(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.refreshing) return this.refreshing;
    let command = "";
    let cwd = "";
    try {
      command = configuredCommand();
      cwd = workingDirectory();
    } catch {
      this.render("");
      return Promise.resolve();
    }
    this.refreshing = runStatuslineCommand(command, cwd, this.timeoutMs)
      .then((line) => this.render(line))
      .catch(() => this.render(""))
      .finally(() => {
        this.refreshing = undefined;
      });
    return this.refreshing;
  }

  private render(line: string): void {
    if (this.disposed) return;
    // A new VS Code item is already empty. Avoid touching it until there is
    // output (or earlier output to clear), and never touch the account item.
    if (line) {
      this.item.text = line;
      this.rendered = true;
      this.item.show();
    } else {
      if (this.rendered) {
        this.item.text = "";
        this.rendered = false;
      }
      this.item.hide?.();
    }
  }

  dispose(): void {
    this.disposed = true;
    this.item.dispose();
  }
}
