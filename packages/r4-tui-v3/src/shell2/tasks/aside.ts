/**
 * A page beside the chat (lane L4 2026-12-04, plan P1). Pure.
 *
 * From `ASIDE_FROM` columns a picker or document page of `pages/` is drawn
 * in the side column at the classic pane's width (`resolvePaneCols`: 38 %
 * from 100 to 139 columns, 45 % from 140), right of a Thread that stays on
 * screen with its live line and its composer. Narrower, a page is the
 * full-width pane it was (`../pane.ts`).
 *
 * Stays full width at every size, by design (README, "Pages beside the
 * chat"): the run form (a form of several fields, each as wide as its
 * value) and Settings (its rows name whole commands such as
 * `NO_COLOR=1 r4 console --shell next --reduced-motion`, which a column of
 * 45 would cut; it is a few keys from the composer, and Esc gives the
 * Thread back). The Sessions inbox is not a page of `pages/` and stays an
 * inbox over everything.
 *
 * The page is drawn by its own controller (`PagesController.page`) at the
 * column's width; this module folds that pane into the column's rows: its
 * header (the crumbs), its body and its prompt row, each behind the
 * drawer's border.
 */

import { resolvePaneCols } from "../../../../r4-console-core/src/lib/pane-layout";
import type { Row } from "../../../../r4-console-core/src/render/index";
import type { Screen } from "../state/screen";
import { BORDER, BORDER_ASCII } from "./panel";

/** Pages are drawn beside the chat from this many columns. */
export const ASIDE_FROM = 120;

/** Pages that stay full width at every size (see the head of this file). */
const FULL_WIDTH_PAGES: ReadonlySet<string> = new Set(["settings"]);

/** What this module reads of the open page (`PagesController.top`). */
export interface OpenPageRef {
  kind: string;
  page: string;
}

/** The open page is drawn beside the chat at `width`. */
export function pageAside(top: OpenPageRef | undefined, width: number): boolean {
  if (top === undefined || width < ASIDE_FROM) return false;
  return top.kind !== "form" && !FULL_WIDTH_PAGES.has(top.page);
}

/** The columns of the side column for a page at `width` (border included). */
export function asideCols(width: number): number {
  return resolvePaneCols(width, null);
}

/** The pane's rows as the side column draws them: header, body, prompt,
 * each behind the border; exactly `height` rows. `pane` was drawn at the
 * column's width less the border (`asideCols(width) - 1`). */
export function asideRows(pane: Screen, height: number, ascii = false): Row[] {
  const border = { text: ascii ? BORDER_ASCII : BORDER, style: "border" } as const;
  const rows = [...pane.header, ...pane.thread, ...pane.dock, ...pane.composer].slice(0, Math.max(0, height));
  const bordered = rows.map((row): Row => ({ region: "thread", spans: [border, ...row.spans] }));
  const blanks = Array.from({ length: Math.max(0, height - bordered.length) }, (): Row => ({ region: "thread", spans: [border] }));
  return [...bordered, ...blanks];
}
