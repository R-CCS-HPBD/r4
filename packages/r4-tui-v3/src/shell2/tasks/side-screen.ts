/**
 * One frame of shell2 with the Tasks side region (lane UX-S4, the mount;
 * plan section 2.2 and mockups [80-D], [120-D]). Pure.
 *
 * | Placement | Frame |
 * |---|---|
 * | `none` | `composeScreen` as without Tasks. |
 * | `page` | The header and the footer of the full screen; the list (`SideFrame.panel`) in place of the Thread, live line and dock; the filter row in place of the composer. |
 * | `drawer`, `dock` | Thread, live line, dock and composer at `threadWidth`; header and footer across the whole terminal; the layout draws the panel beside the Thread. |
 *
 * An open verb menu is drawn in the dock and takes its rows from the Thread.
 */

import { verbFooterKeys, menuRows } from "../menu/render";
import { activeA11y } from "../settings/active";
import { type Screen, type ScreenInput, composeScreen } from "../state/screen";
import { filterRow } from "./panel";
import type { SideFrame, SideState } from "./side";

/** The footer keys while the list has them ([120-D]). */
export const LIST_KEYS: readonly string[] = ["enter open", ". actions", "esc close"];

/** The footer keys of the side region; undefined when the composer has the keys. */
export function sideKeys(side: SideState): readonly string[] | undefined {
  if (side.menu) return verbFooterKeys(side.menu.items);
  return side.open ? LIST_KEYS : undefined;
}

function pageScreen(base: ScreenInput, side: SideState, frame: SideFrame, menu: Screen["dock"]): Screen {
  const full = composeScreen(base);
  return {
    header: full.header,
    thread: frame.panel,
    live: [],
    dock: menu,
    composer: [filterRow(side.list.filter, base.width)],
    footer: full.footer,
  };
}

/** The frame: `base` is the screen input without Tasks (its `keys` already
 * from `sideKeys`), `frame` the region (`sideFrame`). */
export function shellScreen(base: ScreenInput, side: SideState, frame: SideFrame): Screen {
  const { mode, threadWidth } = frame.placement;
  const menu = side.menu ? menuRows(side.menu, mode === "none" || mode === "page" ? base.width : threadWidth, { ascii: activeA11y().ascii }) : [];
  if (mode === "page") return pageScreen(base, side, frame, menu);
  const grown: ScreenInput = { ...base, composerRows: Math.max(1, base.composerRows ?? 1) + menu.length };
  const screen = composeScreen(mode === "none" ? grown : { ...grown, width: threadWidth });
  const withMenu: Screen = { ...screen, dock: [...screen.dock, ...menu] };
  if (mode === "none") return withMenu;
  const full = composeScreen(base);
  return { ...withMenu, header: full.header, footer: full.footer };
}
