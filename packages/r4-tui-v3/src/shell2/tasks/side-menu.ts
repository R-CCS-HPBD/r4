/**
 * The verb menu of a Tasks row, in the Tasks column (UX review 2026-12-30,
 * finding tui-next rubric-28). Pure.
 *
 * `.` on a row of the drawer or the dock opened the menu at the bottom
 * left, over the Thread, a screen's width from the row it acts on. It is
 * drawn in the column now, under the selected row, behind the column's
 * border; the rows it covers come back when it closes. A menu that would
 * run past the foot of the column moves up, and one taller than the
 * column keeps its title and first items.
 */

import { type Row, span } from "../../../../r4-console-core/src/render/index";
import { menuRows } from "../menu/render";
import type { MenuState } from "../menu/types";
import { BORDER, BORDER_ASCII } from "./panel";

export interface SideMenuPlace {
  /** Columns of the column, its border included. */
  width: number;
  /** The panel row of the selected Task; below 0: not on screen. */
  row: number;
  /** Panel rows above the list (the head, the scope's hint): never covered. */
  head: number;
  ascii?: boolean;
}

/** The side keeps every key, the function keys too: a viewer is open (its
 * F5 reads again), or the verb menu of a Tasks row is (a menu keeps every
 * key while it is open, `menu/model.ts`). Until 2026-12-31 F5 on that menu
 * went to the command layer, which answered with the old shell's `F5
 * (Infrastructure) is removed`: a toast about a key nothing here names. */
export function sideOwnsKeys(viewer: unknown, side: { menu: MenuState | null }): boolean {
  return viewer !== null || side.menu !== null;
}

/** The first panel row the menu takes: under the selected row, moved up
 * when it would not fit, never over the head rows. */
export function menuTop(place: Pick<SideMenuPlace, "row" | "head">, menuLength: number, height: number): number {
  const under = (place.row < 0 ? place.head : place.row) + 1;
  return Math.max(place.head, Math.min(under, height - menuLength));
}

/** `panel` with the open menu over the rows under the selected Task. */
export function withSideMenu(panel: readonly Row[], menu: MenuState, place: SideMenuPlace): Row[] {
  const border = span(place.ascii ? BORDER_ASCII : BORDER, "border");
  const room = Math.max(0, panel.length - place.head);
  const rows = menuRows(menu, Math.max(1, place.width - 1), { ascii: place.ascii }).slice(0, room);
  const top = menuTop(place, rows.length, panel.length);
  return panel.map((row, index): Row => {
    const item = rows[index - top];
    return item === undefined ? row : { region: "thread", spans: [border, ...item.spans] };
  });
}
