/**
 * What a click (or Enter) on a Thread row does, if anything (UX review
 * 2026-12-30, web-next-persona-25). The core marks a row `expandable`
 * whenever it starts a block that may hold more; some of those open nothing
 * in this app (a file row, a workflow run that is still running). A row is
 * drawn as a button only when this module finds something for it to do.
 * Pure.
 */

import { blockById, foldItems, isExpandable, isRunTask, tableGet, turnsOf } from "../ui";
import type { Block, SessionView } from "../ui";

export type Activation =
  /** Open or close the block, fold or footer with this id. */
  | { kind: "toggle"; id: string }
  /** Go to this Task's Thread. */
  | { kind: "task"; taskId: string }
  /** Show the tool call that wrote the file: open `ids` in order (the fold
   * that hides it, when there is one, then the tool block). */
  | { kind: "reveal"; ids: string[] };

/** A task block: a run (workflow, team-up, loop, job) opens its Thread,
 * where its steps and the way to its outputs are; a sub-agent opens its
 * peek in place (the last blocks of its own turns), or its Thread when it
 * has no turn to peek at. A block whose Task has not arrived opens nothing. */
function taskActivation(view: SessionView, block: Block): Activation | undefined {
  const taskId = block.ref?.taskId;
  const task = taskId === undefined ? undefined : tableGet(view.tasks, taskId);
  if (task === undefined) return undefined;
  const peek = !isRunTask(task) && turnsOf(view, task.id).length > 0;
  return peek ? { kind: "toggle", id: block.id } : { kind: "task", taskId: task.id };
}

/** The tool block of the same turn that names `path` as its argument and
 * has something to show, with the fold that hides it (if any). */
function writerIds(view: SessionView, block: Block, path: string): string[] | undefined {
  const turn = tableGet(view.turns, block.turnId);
  if (turn === undefined) return undefined;
  const closed = turn.status !== "running";
  for (const item of foldItems(turn.blocks, closed)) {
    const blocks = item.fold ? item.blocks : [item.block];
    const writer = blocks.find((candidate) => candidate.tool?.primaryArg === path && isExpandable(candidate));
    if (writer !== undefined) return item.fold ? [item.id, writer.id] : [writer.id];
  }
  return undefined;
}

/** Has the block a body the core draws when the row is opened? */
function hasBody(block: Block): boolean {
  return (block.body ?? "").trim() !== "";
}

/** An artifact block: an edit with its diff and a citation with its
 * passage open in place (the core draws the block's body under the row);
 * a citation without one opens nothing; any other file, and an edit that
 * reported no diff, opens the tool call of the turn that wrote it, when
 * there is one. Otherwise there is nothing to open. */
function artifactActivation(view: SessionView, block: Block): Activation | undefined {
  const id = block.ref?.artifactId;
  const artifact = id === undefined ? undefined : tableGet(view.artifacts, id);
  if (artifact === undefined) return undefined;
  const inPlace = artifact.kind === "diff" || artifact.kind === "citation";
  if (inPlace && hasBody(block)) return { kind: "toggle", id: block.id };
  if (artifact.kind === "citation") return undefined;
  const ids = writerIds(view, block, artifact.ref) ?? writerIds(view, block, artifact.title);
  return ids === undefined ? undefined : { kind: "reveal", ids };
}

/**
 * What activating the row with id `id` does in `view`; undefined when it
 * does nothing (the row is then no button).
 *
 * - An id that is no block of the view (a fold, a turn footer): toggle.
 * - A `task` block: see `taskActivation`. An `artifact` block: see
 *   `artifactActivation`. Any other block: toggle.
 */
export function activation(view: SessionView | undefined, id: string): Activation | undefined {
  const block = view === undefined ? undefined : blockById(view, id);
  if (view === undefined || block === undefined) return { kind: "toggle", id };
  if (block.kind === "task") return taskActivation(view, block);
  if (block.kind === "artifact") return artifactActivation(view, block);
  return { kind: "toggle", id };
}

/**
 * The open blocks after `act` (per id: 1 open; absent closed). `toggle`
 * flips one id. `reveal` opens every id; when the last (the tool block) is
 * already open it closes that one instead, so a second click folds it back.
 * `task` changes nothing here. Returns a new object, or `open` itself when
 * nothing changes.
 */
export function expandAfter(open: Readonly<Record<string, number>>, act: Activation): Readonly<Record<string, number>> {
  if (act.kind === "task") return open;
  const next = { ...open };
  const ids = act.kind === "toggle" ? [act.id] : act.ids;
  const last = ids.at(-1) as string;
  if (next[last]) {
    delete next[last];
    return next;
  }
  for (const id of ids) next[id] = 1;
  return next;
}
