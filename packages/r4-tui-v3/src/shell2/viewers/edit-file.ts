/**
 * Open a workspace file in the user's editor (audit D5, 2026-12-24): the
 * classic code view's `o`. The console's screen is given to the editor
 * (`suspend`), and taken back when it exits (`resume`).
 *
 * The path comes from the bridge or from git: it is confined to the
 * workspace root like a file the viewer reads (`file-source.ts`), so a
 * change set that names `../../x` opens nothing.
 */

import { spawnSync } from "node:child_process";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { editorForEnv } from "../../lib/external-editor";

export const NO_EDITOR = "set $VISUAL or $EDITOR to open a file in your editor";

/** What the editor needs of the console's renderer. */
export interface EditTerminal {
  suspend(): void;
  resume(): void;
}

export interface EditDeps {
  env?: { VISUAL?: string; EDITOR?: string };
  /** Run the editor on the file; its exit status (null: it did not start). */
  run?: (editor: string, file: string) => { status: number | null; error?: string };
}

function runEditor(editor: string, file: string): { status: number | null; error?: string } {
  const result = spawnSync(editor, [file], { stdio: "inherit" });
  return result.error ? { status: null, error: result.error.message } : { status: result.status };
}

/** `path` inside `root`, absolute; null when it leaves the root. */
export function confinedPath(root: string, path: string): string | null {
  const full = resolve(root, path);
  const rel = relative(resolve(root), full);
  const outside = rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
  return outside ? null : full;
}

/** Open `path` of the workspace `root` in `$VISUAL` / `$EDITOR`; the
 * notice to show when the editor is back. Never throws. */
export function editWorkspaceFile(root: string, path: string, terminal: EditTerminal, deps: EditDeps = {}): string {
  const choice = editorForEnv(deps.env ?? (process.env as { VISUAL?: string; EDITOR?: string }));
  if (choice === null) return NO_EDITOR;
  const file = confinedPath(root, path);
  if (file === null) return `${path} is outside the workspace: not opened`;
  terminal.suspend();
  try {
    const result = (deps.run ?? runEditor)(choice.editor, file);
    if (result.status === null) return `${choice.editor} did not start: ${result.error ?? "unknown error"}`;
    return result.status === 0 ? `$${choice.source} closed: ${path}` : `${choice.editor} exited with status ${result.status}: ${path}`;
  } finally {
    terminal.resume();
  }
}
