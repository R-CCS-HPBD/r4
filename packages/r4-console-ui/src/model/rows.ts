/**
 * The core's rows (`renderLines`, `turnRows`, `askCard`, ...) as what the
 * DOM needs: class names from the tokens mapping and links that are safe to
 * follow. The text is the core's, unchanged, so the web shows the strings
 * the golden files hold. Task w1-07.
 */

import type { Row, Span } from "../core";
import type { RowView, SpanView } from "../types";
import { regionClass, styleClass } from "../tokens";

/**
 * The href of a link span when it is safe to put in an `<a>`: the trimmed
 * text when it starts with `http:`, `https:` or `mailto:` (any letter
 * case) and holds no whitespace and no control character (U+0000–U+001F,
 * U+007F–U+009F) after trimming. Otherwise (absent, empty, `javascript:`,
 * `data:`, a relative path, ...) `undefined`.
 */
export function safeHref(href: string | undefined): string | undefined {
  const trimmed = href?.trim() ?? "";
  if (!/^(?:https?|mailto):/i.test(trimmed)) return undefined;
  if (/[\s\u0000-\u001f\u007f-\u009f]/u.test(trimmed)) return undefined;
  return trimmed;
}

function spanView(span: Span, index: number): SpanView {
  const href = span.style === "link" ? safeHref(span.href) : undefined;
  return {
    key: `s${index}`,
    text: span.text,
    className: styleClass(span.style),
    ...(href === undefined ? {} : { href }),
  };
}

function rowView(row: Row, index: number, focusId?: string): RowView {
  const expandable = row.expandable === true;
  const focused = focusId !== undefined && row.id === focusId;
  const className = `r4-row ${regionClass(row.region)}${expandable ? " r4-expandable" : ""}${focused ? " r4-focused" : ""}`;
  return {
    key: `r${index}`,
    className,
    ...(row.id === undefined ? {} : { id: row.id }),
    expandable,
    focused,
    ...(row.lang === undefined ? {} : { lang: row.lang }),
    spans: row.spans.map(spanView),
    text: row.spans.map((span) => span.text).join(""),
  };
}

/**
 * One RowView per row, same order (see `RowView` in `../types.ts`).
 *
 * - `key` `r<index>`; span keys `s<index>` within the row.
 * - `className`: `r4-row`, a blank, `regionClass(row.region)`; then
 *   ` r4-expandable` when `row.expandable` is true; then ` r4-focused` when
 *   `focusId` is defined and equals `row.id`.
 * - `expandable`: `row.expandable === true`. `focused` as in `className`.
 * - `id`, `lang`: copied when the row has them (no key otherwise).
 * - A span: `text` unchanged, `className` `styleClass(span.style)`; `href`
 *   only when the span's style is `link` and `safeHref(span.href)` gives one.
 * - `text`: the spans' text joined, not trimmed.
 */
export function rowViews(rows: readonly Row[], focusId?: string): RowView[] {
  return rows.map((row, index) => rowView(row, index, focusId));
}
