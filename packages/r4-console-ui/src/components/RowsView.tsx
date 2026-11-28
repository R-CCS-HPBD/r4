/**
 * Rows of styled text in the DOM: the Thread's blocks (and, in tests, the
 * whole screen of `renderLines`). Task w1-07.
 *
 * DOM, from `rowViews(rows, focusId)`:
 *
 *   <div class="r4-rows" role="log" aria-label={label ?? "Thread"}>
 *     <div class={row.className} data-row="" data-id={row.id} data-lang={row.lang}>
 *       <span class={span.className}>text</span>            (no class attribute when "")
 *       <a class=… href={span.href} target="_blank" rel="noopener noreferrer">text</a>
 *     </div>
 *   </div>
 *
 * - `data-id` / `data-lang` only when the row has them.
 * - A row without spans is an empty `<div>`: the row's textContent is
 *   exactly its text, nothing is added.
 * - A click on an expandable row with an id calls `onActivate(id)`.
 *   Expandable rows with an id also get `role="button"` and `tabIndex={0}`,
 *   and Enter or Space (keydown) on them calls `onActivate(id)`.
 */

import type { KeyboardEvent, ReactElement } from "react";

import type { Row } from "../core";
import { rowViews } from "../model/rows";
import type { RowView, SpanView } from "../types";

export interface RowsViewProps {
  rows: readonly Row[];
  /** The id that gets `r4-focused`. */
  focusId?: string;
  onActivate?: (id: string) => void;
  /** aria-label of the container. Default `Thread`. */
  label?: string;
}

type Activate = ((id: string) => void) | undefined;

function activate(id: string | undefined, onActivate: Activate): void {
  if (id !== undefined) onActivate?.(id);
}

function activateOnKey(event: KeyboardEvent<HTMLDivElement>, id: string | undefined, onActivate: Activate): void {
  if (event.key !== "Enter" && event.key !== " ") return;
  event.preventDefault();
  activate(id, onActivate);
}

function SpanElement({ span }: { span: SpanView }): ReactElement {
  const className = span.className || undefined;
  if (span.href !== undefined) {
    return (
      <a className={className} href={span.href} target="_blank" rel="noopener noreferrer">
        {span.text}
      </a>
    );
  }
  return <span className={className}>{span.text}</span>;
}

function RowElement({ row, onActivate }: { row: RowView; onActivate: Activate }): ReactElement {
  const activatable = row.expandable && row.id !== undefined;
  return (
    <div
      className={row.className}
      data-row=""
      data-id={row.id}
      data-lang={row.lang}
      role={activatable ? "button" : undefined}
      tabIndex={activatable ? 0 : undefined}
      onClick={activatable ? () => activate(row.id, onActivate) : undefined}
      onKeyDown={activatable ? (event) => activateOnKey(event, row.id, onActivate) : undefined}
    >
      {row.spans.map((span) => (
        <SpanElement key={span.key} span={span} />
      ))}
    </div>
  );
}

export function RowsView(props: RowsViewProps): ReactElement {
  return (
    <div className="r4-rows" role="log" aria-label={props.label ?? "Thread"}>
      {rowViews(props.rows, props.focusId).map((row) => (
        <RowElement key={row.key} row={row} onActivate={props.onActivate} />
      ))}
    </div>
  );
}
