/**
 * The fold rule (plan section 2.5): more than 4 consecutive successful tool
 * rows of a finished turn fold to one row, `✓ 9 tools · 3 reads · 2 searches
 * · 1 edit (+12 −3)`. Failed and blocked tools, Asks and errors are never in
 * a fold: anything that is not a successful tool ends the run.
 */

import { blockDisplayKind } from "../view/selectors";
import type { Block } from "../view/types";
import { plural } from "./format";
import { SEP } from "./glyphs";

/** A run folds when it is longer than this. */
export const FOLD_OVER = 4;

export type ThreadItem = { fold: false; block: Block } | { fold: true; id: string; blocks: Block[] };

export function isFoldable(block: Block): boolean {
  return blockDisplayKind(block) === "tool" && block.state === "ok";
}

function runItems(run: Block[]): ThreadItem[] {
  if (run.length <= FOLD_OVER) return run.map((block) => ({ fold: false, block }));
  return [{ fold: true, id: `fold:${(run[0] as Block).id}`, blocks: run }];
}

/** The blocks of a turn with the long runs of successful tools grouped. A
 * running turn folds nothing: its rows do not vanish while the user reads. */
export function foldItems(blocks: readonly Block[], turnClosed: boolean): ThreadItem[] {
  const out: ThreadItem[] = [];
  let run: Block[] = [];
  for (const block of blocks) {
    if (turnClosed && isFoldable(block)) {
      run.push(block);
      continue;
    }
    out.push(...runItems(run), { fold: false, block });
    run = [];
  }
  return [...out, ...runItems(run)];
}

/** Tool families by name, first match wins: [pattern, one, many]. */
const FAMILIES: [RegExp, string, string][] = [
  [/edit|write|patch/, "edit", "edits"],
  [/search|grep|glob|find/, "search", "searches"],
  [/read|^cat$|view/, "read", "reads"],
  [/list|^ls$|dir/, "list", "lists"],
  [/fetch|http|web|browse/, "fetch", "fetches"],
  [/exec|shell|bash|command/, "command", "commands"],
];
const OTHER: [RegExp, string, string] = [/^/, "other", "other"];

function familyOf(block: Block): [RegExp, string, string] {
  const name = (block.tool?.name ?? "").toLowerCase();
  return FAMILIES.find(([pattern]) => pattern.test(name)) ?? OTHER;
}

/** `+12 −3` summed over the edits that report a size like it. */
function editStats(blocks: readonly Block[]): string {
  let added = 0;
  let removed = 0;
  let seen = false;
  for (const block of blocks) {
    const match = /\+(\d+)\s*[−-](\d+)/.exec(block.tool?.resultSize ?? "");
    if (!match || familyOf(block)[1] !== "edit") continue;
    seen = true;
    added += Number(match[1]);
    removed += Number(match[2]);
  }
  return seen ? ` (+${added} −${removed})` : "";
}

/** The text of a fold row, without its glyph. */
export function foldSummary(blocks: readonly Block[]): string {
  const counts = new Map<[RegExp, string, string], number>();
  for (const block of blocks) {
    const family = familyOf(block);
    counts.set(family, (counts.get(family) ?? 0) + 1);
  }
  const parts = Array.from(counts, ([family, count]) => {
    const text = plural(count, family[1], family[2]);
    return family[1] === "edit" ? `${text}${editStats(blocks)}` : text;
  });
  return [plural(blocks.length, "tool", "tools"), ...parts].join(SEP);
}
