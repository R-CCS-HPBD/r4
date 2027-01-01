import { resolveObjectAction, activateObject } from "./actions";
import { blurObject, moveObjectFocus } from "./model";
import type { FocusMove, ObjectKeyResult, ObjectSelection } from "./types";

export interface ObjectKeyBinding {
  readonly chord: string;
  readonly keys: string;
  readonly action: string;
}

/** One help/key-routing table for the parent; no bare-letter object verbs.
 * The actions are the help page's rows, in a researcher's words (UX review
 * 2026-12-30, rubric-20: `Thread object`, `Ask card`, `disclose`). */
export const OBJECT_KEY_BINDINGS: readonly ObjectKeyBinding[] = [
  { chord: "up", keys: "Up", action: "go to the item above (the last one when you arrive)" },
  { chord: "down", keys: "Down", action: "go to the item below" },
  { chord: "pageup", keys: "PgUp", action: "one page of items up" },
  { chord: "pagedown", keys: "PgDn", action: "one page of items down" },
  { chord: "home", keys: "Home", action: "the first item" },
  { chord: "end", keys: "End", action: "the last item" },
  { chord: "enter", keys: "Enter", action: "open it: a task's conversation, a file or figure, a waiting question's card; else show or hide its detail" },
  { chord: "right", keys: "Right", action: "open the conversation of the task on this row" },
  { chord: ".", keys: ".", action: "what you can do with this item (open, copy, and its own actions)" },
  { chord: "escape", keys: "Esc", action: "back to the composer" },
  { chord: "tab", keys: "Tab", action: "back to the composer; on an empty composer, go to the last item" },
  { chord: "left", keys: "Left", action: "leave a task's conversation for the one it came from" },
];

const MOVES: Readonly<Record<string, FocusMove>> = {
  up: "previous",
  down: "next",
  pageup: "pagePrevious",
  pagedown: "pageNext",
  home: "first",
  end: "last",
};

function rightKey(selection: ObjectSelection): ObjectKeyResult {
  if (selection.focused?.kind !== "task") return { selection, used: false };
  return { selection, used: true, action: resolveObjectAction(selection, "open_thread") };
}

const LEAVE_KEYS: ReadonlySet<string> = new Set(["escape", "tab"]);

function leaveKey(selection: ObjectSelection): ObjectKeyResult {
  return { selection: blurObject(selection), used: true, leaveFocus: true };
}

/** Pure keyboard reduction. `page` is the visible object count chosen by the host. */
export function objectKey(selection: ObjectSelection, chord: string, page = 10): ObjectKeyResult {
  const move = Object.hasOwn(MOVES, chord) ? MOVES[chord] : undefined;
  if (move) return { selection: moveObjectFocus(selection, move, page), used: true };
  if (!selection.focused) return { selection, used: false };
  if (chord === "enter") return { ...activateObject(selection), used: true };
  if (chord === ".") return { selection, used: true, menuObjectId: selection.focused.id };
  if (chord === "right") return rightKey(selection);
  if (LEAVE_KEYS.has(chord)) return leaveKey(selection);
  return { selection, used: false };
}
