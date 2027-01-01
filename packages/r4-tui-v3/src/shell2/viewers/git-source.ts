/**
 * The working tree's changes, read with git (audit D1, 2026-12-24): the
 * list `/codeview` shows and the diff of one path. Not pure (it runs git);
 * the parsing is the classic `lib/git-changes.ts`, reused.
 *
 * git runs in the workspace root and never in a repository an inherited
 * `GIT_DIR` names (classic 2026-10-21: a console started from a git hook
 * showed, and would have reverted, files of another repository).
 */

import { spawnSync } from "node:child_process";
import { type GitChange, fileDiff, listChanges, revertPath } from "../../lib/git-changes";

export type { GitChange } from "../../lib/git-changes";

/** Variables that point git at a repository other than the cwd's (the
 * classic helper keeps its own copy private). */
const REPO_LOCATORS = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_PREFIX", "GIT_NAMESPACE"];

function cleanEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const name of REPO_LOCATORS) delete env[name];
  return env;
}

/** The working tree's changes (`git status --porcelain`); null when `root`
 * is not inside a git work tree. */
export function gitChanges(root: string): GitChange[] | null {
  return listChanges(root);
}

/** A new file has no diff against HEAD: its whole content as added lines
 * (the classic pane showed `(untracked -> diff shows on first stage)`). */
function newFileDiff(root: string, path: string): string {
  // `--no-index` exits 1 when the two differ: that is the answer, not a failure.
  const out = spawnSync("git", ["diff", "--no-index", "--", "/dev/null", path], { cwd: root, env: cleanEnv() });
  return String(out.stdout ?? "");
}

/** `git diff HEAD -- <path>` in `root` (staged and unstaged together); a
 * path git does not track yet: its content, all added. */
export async function readGitDiff(root: string, path: string): Promise<string> {
  const change = (listChanges(root) ?? []).find((one) => one.path === path);
  if (change === undefined) return "";
  if (change.status !== "A") return fileDiff(path, change.status, root);
  const head = spawnSync("git", ["diff", "HEAD", "--", path], { cwd: root, env: cleanEnv() });
  const staged = head.status === 0 ? String(head.stdout) : "";
  return staged.trim() !== "" ? staged : newFileDiff(root, path);
}

/** `git checkout HEAD -- <path>`: the path as HEAD has it. Destructive: the
 * caller asks first. A file git never tracked cannot be reverted this way. */
export function revertGitPath(root: string, path: string): { ok: boolean; error?: string } {
  return revertPath(path, root);
}
