import { resolveObjectAction, activateObject } from "./actions";
import { blurObject, moveObjectFocus } from "./model";
import type { FocusMove, ObjectKeyResult, ObjectSelection } from "./types";

export interface ObjectKeyBinding {
  readonly chord: string;
  readonly keys: string;
  readonly action: string;
}

/** One help/key-routing table for the parent; no bare-letter object verbs. */
export const OBJECT_KEY_BINDINGS: readonly ObjectKeyBinding[] = [
  { chord: "up", keys: "ArrowUp", action: "focus the previous object (the last when entering)" },
  { chord: "down", keys: "ArrowDown", action: "focus the next object (the first when entering)" },
  { chord: "pageup", keys: "PgUp", action: "focus one page of objects earlier" },
  { chord: "pagedown", keys: "PgDn", action: "focus one page of objects later" },
  { chord: "home", keys: "Home", action: "focus the first object" },
  { chord: "end", keys: "End", action: "focus the last object" },
  { chord: "enter", keys: "Enter", action: "open a Task Thread or Artifact, focus an open Ask card, or disclose" },
  { chord: "right", keys: "ArrowRight", action: "open the focused Task's existing Thread (no pane opens by itself)" },
  { chord: ".", keys: ".", action: "show the focused object's actual-owner actions" },
  { chord: "escape", keys: "Esc", action: "leave Thread focus for the composer" },
  { chord: "tab", keys: "Tab", action: "leave Thread focus for the composer; on an empty composer enter Thread focus" },
  { chord: "left", keys: "ArrowLeft", action: "leave a Task Thread through the existing parent Task controller" },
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
  if (chord === "escape" || chord === "tab") return leaveKey(selection);
  return { selection, used: false };
}
