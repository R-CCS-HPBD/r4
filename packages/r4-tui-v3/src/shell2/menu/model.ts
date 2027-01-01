/**
 * The verb menu (plan sections 2.6 "Verbs" and 2.7): `.` opens one menu for
 * the focused node; accelerator letters work only while it is open. A pure
 * model: `menuKey(menu, chord)` returns the next menu (null: closed) and
 * the id of the item to run.
 */

import type { Turn } from "../../../../r4-console-core/src/view/index";
import type { MenuItem, MenuResult, MenuState, MenuVerb } from "./types";
import { isShellTurn } from "../thread/local-rows";
import { verbLetter } from "./vocab";

/**
 * The verbs with their accelerators, in the same order. A verb of the
 * shared table (`vocab.ts`, 2026-12-25) has its own letter there, the same
 * in every menu; "" says it has none. Any other item, and the second of two
 * with one letter, takes in list order the first letter a to z of its
 * label (lower-cased, read left to right, other characters skipped) that
 * is free; "" when every letter of the label is taken or it has none.
 */
export function menuItems(verbs: readonly MenuVerb[]): MenuItem[] {
  const taken = new Set<string>();
  const own = verbs.map((verb) => ownKey(verbLetter(verb.id), taken));
  return verbs.map((verb, index) => ({ id: verb.id, label: verb.label, key: own[index] ?? takeKey(verb.label, taken) }));
}

/** The table's letter while it is free; undefined: the label gives one. */
function ownKey(letter: string | undefined, taken: Set<string>): string | undefined {
  if (letter === undefined || letter === "") return letter;
  if (taken.has(letter)) return undefined;
  taken.add(letter);
  return letter;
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

/** A key named beside an item: a letter, or `f5` (`read again`). */
function runAccelerator(menu: MenuState, chord: string): MenuResult {
  if (chord.length !== 1 && !/^f\d+$/u.test(chord)) return { menu };
  const key = chord.toLowerCase();
  const item = menu.items.find((candidate) => candidate.key !== "" && candidate.key === key);
  return item ? { menu: null, run: item.id } : { menu };
}

/** What `turnVerbs` reads of a turn; only the status is required. */
export type VerbTurn = Pick<Turn, "status"> & Partial<Pick<Turn, "id" | "user" | "taskId" | "blocks">>;

const DETAILS: MenuVerb = { id: "details", label: "details" };
/** The ids the server gives its own turns (`t1`, `t2`): what `/save` names. */
const SERVER_TURN_ID = /^t\d+$/;

/** The session's own turn that a prompt started: what can be sent again. */
function hasPrompt(turn: VerbTurn): boolean {
  return turn.taskId === undefined && (turn.user ?? "").trim() !== "";
}

/** `resend`; for the turn of a `!command` the command comes back to the
 * composer instead (its old result is not sent as a new one). */
export const RUN_AGAIN = "run again (from the composer)";
function resendLabel(turn: VerbTurn): string {
  return isShellTurn({ id: turn.id ?? "", user: turn.user ?? "", blocks: turn.blocks }) ? RUN_AGAIN : "resend";
}

/** `save to knowledge` and `fork session` of a finished turn of the
 * session's own Thread. */
function keepVerbs(turn: VerbTurn): MenuVerb[] {
  if (turn.taskId !== undefined || turn.id === undefined) return [];
  const save = turn.status === "done" && SERVER_TURN_ID.test(turn.id) ? [{ id: "save", label: "save to knowledge" }] : [];
  return [...save, { id: "fork", label: "fork session" }];
}

/**
 * The verbs of a turn (`.` on its footer row, mockup [80-E]).
 *
 * | Turn | Verbs (id: label) |
 * |---|---|
 * | `failed` | `retry`, `edit`, `details`, `log` (the page `/log`, 2026-12-25; label and id are the same word) |
 * | `running` | `details` |
 * | `done`, `stopped` | `retry: resend` (`run again (from the composer)` for the turn of a `!command`, 2026-12-30) and `edit: edit (rewinds to here)` when the turn is the session's own and has a prompt; `details`; `save: save to knowledge` for a `done` turn whose id is the server's (`t<n>`); `fork: fork session` |
 * | undefined | none |
 *
 * 2026-12-24 (next-shell parity rows G21, G22, keys C10 to C13): only a
 * failed turn had verbs. `retry` of a failed turn rewinds to its prompt
 * and sends it again; of any other turn it sends the prompt again as a new
 * turn and cuts nothing (the classic `r`), so its label is `resend`.
 */
export function turnVerbs(turn: VerbTurn | undefined): MenuVerb[] {
  if (!turn) return [];
  if (turn.status === "running") return [DETAILS];
  if (turn.status === "failed") return [{ id: "retry", label: "retry" }, { id: "edit", label: "edit" }, DETAILS, { id: "log", label: "log" }];
  const again = hasPrompt(turn) ? [{ id: "retry", label: resendLabel(turn) }, { id: "edit", label: "edit (rewinds to here)" }] : [];
  return [...again, DETAILS, ...keepVerbs(turn)];
}
