/**
 * One frame of shell2 with the Tasks side region (lane UX-S4, the mount;
 * plan section 2.2 and mockups [80-D], [120-D]). Pure.
 *
 * | Placement | Frame |
 * |---|---|
 * | `none` | `composeScreen` as without Tasks. |
 * | `page` | A pane (`../pane.ts`, lane ux 2026-12-04): `project › Tasks` in the header, the list (`SideFrame.panel`) in place of the Thread, live line and dock, the filter row in place of the composer, the list's keys in the footer. |
 * | `drawer`, `dock` | Thread, live line, dock and composer at `threadWidth`; header and footer across the whole terminal; the layout draws the panel beside the Thread. |
 *
 * An open verb menu of a page is drawn in the dock and takes its rows from
 * the list. Of a drawer or a dock it is drawn in the column, under the row
 * it acts on (`side.ts` `sideFrame`, `side-menu.ts`; UX review 2026-12-30,
 * rubric-28: it stood at the bottom left, over the Thread).
 */

import { attention, sessionAttention } from "../../../../r4-console-core/src/tasks/index";
import { KEY, escKey, footerKeys, helpKey } from "../keys-vocab";
import { verbFooterKeys, menuRows } from "../menu/render";
import { type PaneChrome, paneChrome, paneScreen } from "../pane";
import { activeA11y, activeGlyphOptions } from "../settings/active";
import { toastAt } from "../state/nav";
import { type Screen, type ScreenInput, composeScreen } from "../state/screen";
import type { RowCan } from "./list-state";
import { PANEL_TITLE, filterRow } from "./panel";
import { type SideFrame, type SideState, sideHasKeys } from "./side";
import type { SideMode } from "./types";

const CAN_ALL: RowCan = { open: true, actions: true };

/** The footer keys while the list has them ([120-D]): what Esc does is
 * `clear` while the filter has text, else `close` (`../keys-vocab.ts`).
 * `can`: what the selected row answers to. */
export function listKeys(filter = "", hasRows = true, can: RowCan = CAN_ALL): string[] {
  const row = [can.open ? KEY.open : "", can.actions ? KEY.actions : ""];
  return footerKeys([...(hasRows ? row : []), escKey({ filter })]);
}

/** The keys of the list with no filter. */
export const LIST_KEYS: readonly string[] = listKeys();

/** The keys of a drawer or a dock with the keys (lane L4 2026-12-04, plan
 * P2): Tab gives them to the composer and the region stays, so it is named
 * in place of `. actions` (the help page keeps that one). */
export function columnKeys(filter = "", hasRows = true, can: RowCan = CAN_ALL): string[] {
  return footerKeys([hasRows && can.open ? KEY.open : "", KEY.tabChat, escKey({ filter })]);
}

/** The footer keys of the side region; undefined when the composer has the
 * keys. `mode`: where the list is drawn (a page has no Tab). */
export function sideKeys(side: SideState, mode: SideMode = "page", hasRows = true, can: RowCan = CAN_ALL): readonly string[] | undefined {
  if (side.menu) return verbFooterKeys(side.menu.items);
  if (!sideHasKeys(side)) return undefined;
  return mode === "page" ? listKeys(side.list.filter, hasRows, can) : columnKeys(side.list.filter, hasRows, can);
}

/** The chrome every pane shares, read from the screen input of this frame:
 * the header summary over every open session, the toast (or the notice). */
export function inputChrome(base: ScreenInput): PaneChrome {
  const toast = toastAt(base.nav, base.now) || base.nav.notice;
  const counts = base.state === undefined ? sessionAttention(base.view) : attention(base.state, base.view.session.id);
  return paneChrome(base.view, { attention: counts, exceptions: base.exceptions, toast, glyphs: activeGlyphOptions() });
}

/** The frame a pane replaces: one composer row, so the pane's body has
 * every row between the header and its prompt whatever the draft's height. */
export function paneBase(base: ScreenInput): Screen {
  return composeScreen({ ...base, composerRows: 1 });
}

function pageScreen(base: ScreenInput, side: SideState, frame: SideFrame, menu: Screen["dock"]): Screen {
  const pane = {
    crumbs: [PANEL_TITLE],
    body: frame.panel,
    prompt: filterRow(side.list.filter, base.width, frame.scope).spans,
    dock: menu,
    keys: base.keys ?? [],
    help: helpKey("typing"),
  };
  return paneScreen(paneBase(base), pane, inputChrome(base), base.width);
}

/** The frame: `base` is the screen input without Tasks (its `keys` already
 * from `sideKeys`), `frame` the region (`sideFrame`). */
export function shellScreen(base: ScreenInput, side: SideState, frame: SideFrame): Screen {
  const { mode, threadWidth } = frame.placement;
  const inColumn = mode === "drawer" || mode === "dock";
  const menu = side.menu && !inColumn ? menuRows(side.menu, base.width, { ascii: activeA11y().ascii }) : [];
  if (mode === "page") return pageScreen(base, side, frame, menu);
  const grown: ScreenInput = { ...base, composerRows: Math.max(1, base.composerRows ?? 1) + menu.length };
  const screen = composeScreen(mode === "none" ? grown : { ...grown, width: threadWidth });
  const withMenu: Screen = { ...screen, dock: [...screen.dock, ...menu] };
  if (mode === "none") return withMenu;
  const full = composeScreen(base);
  return { ...withMenu, header: full.header, footer: full.footer };
}
