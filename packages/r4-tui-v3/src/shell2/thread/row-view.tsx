/**
 * One row of the core renderer on the terminal, and a region of them.
 *
 * A row is one `<text>` of height 1 whose content is replaced, never
 * appended to: the solid reconciler of opentui 0.3.4 appends a reactive
 * StyledText child's chunks on every change (src/ui/StyledTextView.tsx has
 * the story), so the content is assigned in a render effect.
 */

import type { StyledText } from "@opentui/core";
import { Index, createRenderEffect, onMount } from "solid-js";
import type { Row } from "../../../../r4-console-core/src/render/index";
import { rowStyledText } from "./styles";

interface TextNode {
  content: StyledText | string;
}

interface Point {
  x: number;
  y: number;
}

/** A click, not a drag: the button went down and came up on one cell (a
 * drag selects text and must not open the row under it). */
function clickHandlers(onClick: (() => void) | undefined): { down?: (event: Point) => void; up?: (event: Point) => void } {
  if (!onClick) return {};
  let pressed: Point | undefined;
  return {
    down: (event) => {
      pressed = { x: event.x, y: event.y };
    },
    up: (event) => {
      const same = pressed !== undefined && pressed.x === event.x && pressed.y === event.y;
      pressed = undefined;
      if (same) onClick();
    },
  };
}

export function RowView(props: { row: Row; onClick?: () => void }) {
  let node: TextNode | undefined;
  const click = clickHandlers(props.onClick);
  onMount(() => {
    createRenderEffect(() => {
      const content = rowStyledText(props.row);
      if (node) node.content = content;
    });
  });
  return <text height={1} flexShrink={0} wrapMode="none" onMouseDown={click.down} onMouseUp={click.up} ref={(el: TextNode) => (node = el)} />;
}

/** The rows of one region, top to bottom. Rows are keyed by position: a
 * frame that changes one row repaints one `<text>`. `onRowClick` gets the
 * position of a clicked row (the Thread's rows; no other region has it). */
export function RowsView(props: { rows: readonly Row[]; onRowClick?: (index: number) => void }) {
  const clicked = props.onRowClick;
  return <Index each={props.rows}>{(row, index) => <RowView row={row()} onClick={clicked ? () => clicked(index) : undefined} />}</Index>;
}
