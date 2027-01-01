/**
 * The files a turn edited (2026-12-24, next-shell parity row G01, audit
 * `chat.md`). A write tool's result is a summary line and then the unified
 * diff of the edit (`r4/src/r4/companion/tools.py` `_file_write`,
 * `_file_edit`). The classic shell draws those diffs as a card under the
 * answer; here each edited file is one row of the Thread.
 *
 * The shape, for every consumer of the view (no contract field is new):
 *
 *   artifact  { id: "diff:<path>", kind: "diff", title: <path>, ref: <path> }
 *   block     { id: "<turn>:edit:<path>", kind: "artifact", state: "ok", summary: <path>,
 *               body: <the unified diff>, ref: { artifactId } }
 *
 * The blocks are added when the turn closes, after its last text and before
 * its citations, so they never break a run of tool rows (the fold rule).
 * `ref` is the path the diff viewer asks `get_session_changes` for.
 */

import { embeddedDiffStart } from "../lib/modified-files";
import { type Rec } from "../view/fields";
import { type OpenTool, type Projection, type Thread, emit } from "./state";

/** The path a diff's `+++ b/<path>` header names; "" without one. */
function headerPath(lines: readonly string[]): string {
  const header = lines.find((source) => source.startsWith("+++ ") && !source.startsWith("+++ /dev/null"));
  return header === undefined ? "" : header.slice(4).replace(/^b\//, "").trim();
}

/** `./src/x.py` and `src/x.py` are one file. */
function cleanPath(path: string): string {
  return path.replace(/^(?:\.\/)+/, "");
}

/** A later diff of the same file, without its `---` / `+++` header. */
function hunksOnly(lines: readonly string[]): string[] {
  return lines.filter((source) => !source.startsWith("--- ") && !source.startsWith("+++ "));
}

/** A write tool succeeded: remember its file and its diff for the turn. */
export function recordEdit(thread: Thread, tool: OpenTool, result: string): void {
  const all = result.replace(/\n+$/, "").split("\n");
  const start = embeddedDiffStart(all);
  const diff = start < 0 ? [] : all.slice(start);
  const path = cleanPath(headerPath(diff) || tool.primaryArg);
  if (path === "") return;
  const edits = thread.facts.edits;
  const known = edits.find((edit) => edit.path === path);
  if (!known) edits.push({ path, diff: diff.join("\n") });
  else known.diff = [known.diff, ...hunksOnly(diff)].filter((part) => part !== "").join("\n");
}

/** One row per edited file of the open turn; the list is then empty, so a
 * second call adds nothing. */
export function flushEdits(p: Projection, thread: Thread, at: number): void {
  const turnId = thread.turnId;
  const edits = thread.facts.edits.splice(0);
  if (turnId === null) return;
  const producedBy: Rec = thread.taskId ? { turnId, taskId: thread.taskId } : { turnId };
  for (const edit of edits) {
    const artifactId = `diff:${edit.path}`;
    emit(p, at, "artifact.add", { artifact: { id: artifactId, kind: "diff", title: edit.path, ref: edit.path, producedBy } });
    // The id is the path's: it takes no number, so the ids of the blocks
    // after it are what they were before these rows existed.
    const block: Rec = { id: `${turnId}:edit:${edit.path}`, turnId, kind: "artifact", state: "ok", summary: edit.path, ref: { artifactId } };
    if (edit.diff !== "") block.body = edit.diff;
    emit(p, at, "block.add", { block });
  }
}
