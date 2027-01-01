/**
 * The verb menu as rows, and the footer's keys while it is open (plan
 * section 2.6). Pure.
 */

import { type Row, type Span, span, truncateSpans } from "../../../../r4-console-core/src/render/index";
import { KEY } from "../keys-vocab";
import type { MenuItem, MenuState, MenuVerb } from "./types";

export const MENU_POINTER = "▸";

export const MENU_POINTER_ASCII = ">";

/**
 * The open menu as rows of region `dock`, one title row and one row per
 * item, each cut to `width` columns with `truncateSpans`.
 *
 * - Title row: `span(" . <title>", "bold")`.
 * - Item row, three spans:
 *   1. the lead: ` ▸ ` for the highlighted item (style `bold`), three blanks
 *      for the others (no style); with `options.ascii` the pointer is `>`;
 *   2. the accelerator: the item's `key` and a blank, style `dim`; two
 *      blanks when the key is "";
 *   3. the label: style `bold` for the highlighted item, no style else.
 *
 * So `stop` highlighted reads ` ▸ s stop` and `logs` below it `   l logs`.
 */
export function menuRows(menu: MenuState, width: number, options: { ascii?: boolean } = {}): Row[] {
  const title = dockRow([span(` . ${menu.title}`, "bold")], width);
  const items = menu.items.map((item, index) =>
    dockRow(itemSpans(item, index === menu.selected, options.ascii === true), width),
  );
  return [title, ...items];
}

function dockRow(spans: readonly Span[], width: number): Row {
  return { region: "dock", spans: truncateSpans(spans, width) };
}

function itemSpans(item: MenuItem, highlighted: boolean, ascii: boolean): Span[] {
  const pointer = ascii ? MENU_POINTER_ASCII : MENU_POINTER;
  const lead = highlighted ? ` ${pointer} ` : "   ";
  return [
    span(lead, highlighted ? "bold" : undefined),
    span(item.key === "" ? "  " : `${item.key} `, "dim"),
    span(item.label, highlighted ? "bold" : undefined),
  ];
}

/** The footer keys while a verb menu is open: `enter run · esc close`, the
 * same for every menu (2026-12-25, UX review finding 10). The verbs are on
 * screen with their letters; the footer used to list them again, the first
 * as `. stop`, as if the dot stopped it. No verb: `[]`. */
export function verbFooterKeys(verbs: readonly MenuVerb[]): string[] {
  return verbs.length === 0 ? [] : [KEY.run, KEY.close];
}
