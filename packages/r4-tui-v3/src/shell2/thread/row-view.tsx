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

export function RowView(props: { row: Row }) {
  let node: TextNode | undefined;
  onMount(() => {
    createRenderEffect(() => {
      const content = rowStyledText(props.row);
      if (node) node.content = content;
    });
  });
  return <text height={1} flexShrink={0} wrapMode="none" ref={(el: TextNode) => (node = el)} />;
}

/** The rows of one region, top to bottom. Rows are keyed by position: a
 * frame that changes one row repaints one `<text>`. */
export function RowsView(props: { rows: readonly Row[] }) {
  return <Index each={props.rows}>{(row) => <RowView row={row()} />}</Index>;
}
