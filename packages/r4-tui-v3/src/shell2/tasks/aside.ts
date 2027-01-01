/**
 * A page beside the chat (lane L4 2026-12-04, plan P1). Pure.
 *
 * From `ASIDE_FROM` columns a picker or document page of `pages/` is drawn
 * in the side column, right of a Thread that stays on screen with its live
 * line and its composer: at the classic pane's width (`resolvePaneCols`:
 * 45 % from 140 columns), and never under `ASIDE_MIN` columns or half the
 * terminal, whichever is less (UX review 2026-12-30, rubric-06: at 120
 * columns the column was 45, and a page showed less than at 80, where it
 * has the whole width). Narrower, a page is the full-width pane it was
 * (`../pane.ts`). Ctrl+W gives a page beside the chat the whole width, and
 * back (`PagesController.toggleWide`).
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
import { type Row, asciiRow } from "../../../../r4-console-core/src/render/index";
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

/** A page beside the chat has at least this many columns (border
 * included), or half the terminal when that is less. */
export const ASIDE_MIN = 60;

/** The columns of the side column for a page at `width` (border included). */
export function asideCols(width: number): number {
  return Math.max(resolvePaneCols(width, null), Math.min(ASIDE_MIN, Math.floor(width / 2)));
}

/** The pane's rows as the side column draws them: header, body, prompt,
 * each behind the border; exactly `height` rows. `pane` was drawn at the
 * column's width less the border (`asideCols(width) - 1`). */
export function asideRows(pane: Screen, height: number, ascii = false): Row[] {
  const border = { text: ascii ? BORDER_ASCII : BORDER, style: "border" } as const;
  const rows = [...pane.header, ...pane.thread, ...pane.dock, ...pane.composer].slice(0, Math.max(0, height));
  // The ASCII set goes by the region a row had in its pane (2026-12-25).
  const drawn = ascii ? rows.map(asciiRow) : rows;
  const bordered = drawn.map((row): Row => ({ region: "thread", spans: [border, ...row.spans] }));
  const blanks = Array.from({ length: Math.max(0, height - bordered.length) }, (): Row => ({ region: "thread", spans: [border] }));
  return [...bordered, ...blanks];
}
