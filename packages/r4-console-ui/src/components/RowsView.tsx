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
 * - `canActivate(id)` false: that row is no control. It has no role, no
 *   tabIndex, no handler and no `r4-expandable` class (the pointer and the
 *   hover of a button), whatever the core's `expandable` says: a row that
 *   opens nothing must not be announced as a button.
 * - Keyboard focus stays on the row the user activated (UX review
 *   2026-12-30, web-next-persona-25): rows are keyed by position, so when
 *   activating a row puts rows above it (a file row that opens the tool
 *   call that wrote it) the focused element would become another row, or
 *   no control at all, and the focus would fall to the page. After each
 *   render the control with the activated id gets the focus back, as long
 *   as the focus has not gone somewhere else (a blur inside the container
 *   ends it). The control is then scrolled into view if the new rows
 *   pushed it out of its scroller (`scrollIntoView`, nearest edge): the
 *   next key press must not act on a row the user cannot see.
 */

import { type KeyboardEvent, type ReactElement, type RefObject, useLayoutEffect, useRef } from "react";

import type { Row } from "../core";
import { rowViews } from "../model/rows";
import type { RowView, SpanView } from "../types";

export interface RowsViewProps {
  rows: readonly Row[];
  /** The id that gets `r4-focused`. */
  focusId?: string;
  onActivate?: (id: string) => void;
  /** Does activating the row with this id do something? Default: yes. */
  canActivate?: (id: string) => boolean;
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

type CanActivate = ((id: string) => boolean) | undefined;

function isActivatable(row: RowView, canActivate: CanActivate): boolean {
  if (!row.expandable || row.id === undefined) return false;
  return canActivate === undefined || canActivate(row.id);
}

/** The row's classes; a row that is no control loses the button's look. */
function rowClassName(row: RowView, activatable: boolean): string {
  return activatable ? row.className : row.className.replace(" r4-expandable", "");
}

function RowElement({ row, onActivate, canActivate }: { row: RowView; onActivate: Activate; canActivate: CanActivate }): ReactElement {
  const activatable = isActivatable(row, canActivate);
  return (
    <div
      className={rowClassName(row, activatable)}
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

/** The control (a row drawn as a button) with id `id` under `container`. */
function controlWithId(container: HTMLElement, id: string): HTMLElement | undefined {
  for (const element of container.querySelectorAll<HTMLElement>('[data-row][role="button"]')) {
    if (element.dataset.id === id) return element;
  }
  return undefined;
}

/** May the focus be taken back: it is nowhere (the page), or still on some
 * row of this container. Never from a control elsewhere on the page. */
function focusIsOurs(container: HTMLElement): boolean {
  const active = document.activeElement;
  return active === null || active === document.body || container.contains(active);
}

/** Gives the focus back to the control with the kept id when a render
 * took it away. `kept.current` is cleared by `activate` callers and by a
 * blur (see RowsView). */
function restoreFocus(container: HTMLElement | null, kept: RefObject<string | undefined>): void {
  const id = kept.current;
  if (container === null || id === undefined) return;
  const control = controlWithId(container, id);
  if (control === undefined || control === document.activeElement || !focusIsOurs(container)) return;
  control.focus({ preventScroll: true });
  // Rows opened above pushed the control down: bring it back into view,
  // moving the scroller only when the control left it.
  control.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  // The blur of the element that had the focus cleared the id: keep it.
  kept.current = id;
}

export function RowsView(props: RowsViewProps): ReactElement {
  const container = useRef<HTMLDivElement>(null);
  const kept = useRef<string | undefined>(undefined);
  const { onActivate } = props;
  const activateAndKeep = (id: string) => {
    const active = document.activeElement;
    kept.current = active instanceof HTMLElement && active.dataset.id === id ? id : undefined;
    onActivate?.(id);
  };
  useLayoutEffect(() => restoreFocus(container.current, kept));
  return (
    <div
      className="r4-rows"
      role="log"
      aria-label={props.label ?? "Thread"}
      ref={container}
      onBlur={() => {
        kept.current = undefined;
      }}
    >
      {rowViews(props.rows, props.focusId).map((row) => (
        <RowElement key={row.key} row={row} onActivate={onActivate && activateAndKeep} canActivate={props.canActivate} />
      ))}
    </div>
  );
}
