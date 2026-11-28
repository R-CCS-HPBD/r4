/**
 * The verb menu (plan sections 2.6 "Verbs" and 2.7): `.` opens one menu for
 * the focused node; accelerator letters work only while it is open. A pure
 * model: `menuKey(menu, chord)` returns the next menu (null: closed) and
 * the id of the item to run.
 */

import type { Turn } from "../../../../r4-console-core/src/view/index";
import type { MenuItem, MenuResult, MenuState, MenuVerb } from "./types";

/**
 * The verbs with their accelerators, in the same order. Each item takes,
 * in list order, the first letter a to z of its label (lower-cased, read
 * left to right, other characters skipped) that no earlier item took; ""
 * when every letter of the label is taken or it has none. So `stop`,
 * `logs`, `traces`, `open DAG`, `copy job id` get `s`, `l`, `t`, `o`, `c`,
 * and `stop`, `step` get `s`, `t`.
 */
export function menuItems(verbs: readonly MenuVerb[]): MenuItem[] {
  const taken = new Set<string>();
  return verbs.map((verb) => ({ id: verb.id, label: verb.label, key: takeKey(verb.label, taken) }));
}

function takeKey(label: string, taken: Set<string>): string {
  for (const char of label.toLowerCase()) {
    if (char < "a" || char > "z" || taken.has(char)) continue;
    taken.add(char);
    return char;
  }
  return "";
}

/** The menu of `verbs` with the first item highlighted; null when there is
 * no verb. */
export function openMenu(title: string, verbs: readonly MenuVerb[]): MenuState | null {
  return verbs.length === 0 ? null : { title, items: menuItems(verbs), selected: 0 };
}

/**
 * One key while the menu is open.
 *
 * | Chord | Result |
 * |---|---|
 * | `up`, `down` | The highlight moves one item and wraps at both ends. A new menu object; no `run`. |
 * | `enter` | `{ menu: null, run: <id of the highlighted item> }`. |
 * | `escape`, `.` | `{ menu: null }` (no `run` key). |
 * | `1` to `9` | The item at that position (1 is the first): `{ menu: null, run: id }`. No item there: `{ menu }`, the same object. |
 * | a letter | Lower-cased; when it is the `key` of an item: `{ menu: null, run: id }`. |
 * | anything else | `{ menu }`, the same object: the menu keeps every key while it is open. |
 */
export function menuKey(menu: MenuState, chord: string): MenuResult {
  if (chord === "up") return moveSelection(menu, -1);
  if (chord === "down") return moveSelection(menu, 1);
  if (chord === "enter") return runItem(menu, menu.selected);
  if (chord === "escape" || chord === ".") return { menu: null };
  if (isPosition(chord)) return runItem(menu, Number(chord) - 1);
  return runAccelerator(menu, chord);
}

function moveSelection(menu: MenuState, delta: number): MenuResult {
  const count = menu.items.length;
  return { menu: { ...menu, selected: (menu.selected + delta + count) % count } };
}

function runItem(menu: MenuState, index: number): MenuResult {
  const item = menu.items[index];
  return item ? { menu: null, run: item.id } : { menu };
}

function isPosition(chord: string): boolean {
  return chord.length === 1 && chord >= "1" && chord <= "9";
}

function runAccelerator(menu: MenuState, chord: string): MenuResult {
  if (chord.length !== 1) return { menu };
  const key = chord.toLowerCase();
  const item = menu.items.find((candidate) => candidate.key !== "" && candidate.key === key);
  return item ? { menu: null, run: item.id } : { menu };
}

/** The verbs of a turn (`.` with no Task focused, mockup [80-E]): for a
 * turn whose status is `failed`, `retry`, `edit` and `details` (id and
 * label are the same word), in that order; for any other turn, and for
 * undefined, none. */
export function turnVerbs(turn: Pick<Turn, "status"> | undefined): MenuVerb[] {
  if (turn?.status !== "failed") return [];
  return [
    { id: "retry", label: "retry" },
    { id: "edit", label: "edit" },
    { id: "details", label: "details" },
  ];
}
