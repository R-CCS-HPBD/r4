/**
 * The user's folds on top of the core's (plan section 2.7: Left and Right
 * fold in the Tasks list). The core folds a finished subtree after 60 s
 * (`TaskNode.folded`); `FoldOverrides` says what the user set by hand. Pure:
 * nothing is changed in place.
 */

import { type TaskNode, type TaskRowRef, type TaskSections, type TreeRowRef, flattenNodes } from "../../../../r4-console-core/src/tasks/index";
import { rowKey } from "./row-key";
import type { FoldOverrides } from "./types";

/** Whether the row's children are hidden: the override under `rowKey(ref)`
 * when there is one (an own key of `overrides`), else the node's own
 * `folded`. Always false for a row under Needs you and for a node without
 * children. */
export function effectiveFolded(overrides: FoldOverrides, ref: TaskRowRef): boolean {
  if (ref.section === "needs" || ref.node === undefined || ref.node.children.length === 0) return false;
  const key = rowKey(ref);
  return Object.hasOwn(overrides, key) ? overrides[key]! : ref.node.folded;
}

/** A row whose node carries the effective fold, copied only when it changes. */
function withFold(ref: TreeRowRef, folded: boolean): TreeRowRef {
  return folded === ref.node.folded ? ref : { ...ref, node: { ...ref.node, folded } };
}

/** The rows revealed below an opened node, in tree order. */
function openedChildren(overrides: FoldOverrides, ref: TreeRowRef): TreeRowRef[] {
  const out: TreeRowRef[] = [];
  for (const child of ref.node.children) {
    const childRef: TreeRowRef = { section: ref.section, sid: ref.sid, depth: child.depth, origin: "", node: child };
    const folded = effectiveFolded(overrides, childRef);
    out.push(withFold(childRef, folded));
    if (!folded) out.push(...openedChildren(overrides, childRef));
  }
  return out;
}

/** `ref` is a descendant of the folded row when its session and Task id match. */
function isHiddenRow(ref: TreeRowRef, sid: string, ids: ReadonlySet<string>): boolean {
  return ref.sid === sid && ids.has(ref.node.task.id);
}

/** One section list, with folded descendants removed and opened ones inserted. */
function foldRows(rows: readonly TreeRowRef[], overrides: FoldOverrides): TreeRowRef[] {
  const out: TreeRowRef[] = [];
  let hiddenSid: string | undefined;
  let hiddenIds: ReadonlySet<string> = new Set();
  for (const ref of rows) {
    if (hiddenSid !== undefined && isHiddenRow(ref, hiddenSid, hiddenIds)) continue;
    hiddenSid = undefined;
    hiddenIds = new Set();
    const folded = effectiveFolded(overrides, ref);
    out.push(withFold(ref, folded));
    if (folded === ref.node.folded) continue;
    if (folded) {
      hiddenSid = ref.sid;
      hiddenIds = new Set(flattenNodes(ref.node.children).map((node) => node.task.id));
    } else {
      out.push(...openedChildren(overrides, ref));
    }
  }
  return out;
}

/**
 * `sections` with the user's folds applied to Running and Done.
 *
 * - `needs` and `counts` are returned as they are (the same references).
 * - With no override that changes a row, `running` and `done` hold the same
 *   row objects in the same order.
 * - **Fold** (override true on a row whose node has children and is not
 *   folded): the row is replaced by a copy whose `node` is a copy with
 *   `folded: true` (so the row text reads `(+N)`), and the rows that follow
 *   it IN THE SAME LIST, belong to the same session (`sid`) and are nodes
 *   below it (any depth, by Task id: `flattenNodes(node.children)`) are
 *   left out, up to the first row that is not one of those. A node below it
 *   that the core listed in the other section stays there.
 * - **Open** (override false on a row whose node is folded): the row is
 *   replaced by a copy with `folded: false`, and right after it come rows
 *   for its children, in the children's order, each
 *   `{ section: the row's, sid: the row's, depth: child.depth, origin: "", node: child }`,
 *   each followed by its own children in the same way unless it is folded
 *   (`effectiveFolded`, so an override applies there too; its `node.folded`
 *   is set to the effective value in a copy when it differs).
 * - An override on a row without children, an override equal to the node's
 *   own `folded`, and a key that matches no row change nothing.
 * - The input is never changed.
 */
export function applyFolds(sections: TaskSections, overrides: FoldOverrides): TaskSections {
  return { ...sections, running: foldRows(sections.running, overrides), done: foldRows(sections.done, overrides) };
}
