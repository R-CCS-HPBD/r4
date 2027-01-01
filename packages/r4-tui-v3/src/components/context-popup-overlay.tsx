/** Graphical /context snapshot; fetching and Esc never interrupt the turn. */

import { For, createMemo } from "solid-js";
import type { KeyEvent, ScrollBoxRenderable } from "@opentui/core";
import { workspace } from "../stores";
import { palette } from "../themes";
import { KeyTrap } from "./key-trap";
import { Floating } from "../ui/Floating";
import { closeContextPopup, refreshContextPopup } from "../lib/context-popup";
import {
  contextPopupFooter,
  contextPopupRows,
  type ContextPopupRow,
  type ContextRowTone,
} from "../lib/context-popup-layout";
import { useTerminalDims } from "../lib/terminal-dims";
import { truncate } from "../lib/text";

/** Text columns inside the popup (padding excluded), including narrow mode. */
export function contextPopupWidth(cols: number): number {
  const outer = cols < 60 ? cols : Math.floor(cols * 0.72);
  return Math.max(1, outer - 2);
}

function rowColor(tone: ContextRowTone): string {
  const colors: Record<ContextRowTone, string> = {
    accent: palette.accent,
    dim: palette.fgDim,
    normal: palette.fg,
    bright: palette.fgBright,
    ok: palette.statusOk,
    warn: palette.statusWarn,
    error: palette.statusErr,
  };
  return colors[tone];
}

function PopupRow(props: { row: ContextPopupRow; width: number }) {
  return (
    <box height={1} width="100%" overflow="hidden">
      <text fg={rowColor(props.row.tone)}>{truncate(props.row.text, props.width)}</text>
    </box>
  );
}

const SCROLL_KEYS: Record<string, (top: number, page: number, full: number) => number> = {
  up: (top) => top - 1,
  down: (top) => top + 1,
  pageup: (top, page) => top - page,
  pagedown: (top, page) => top + page,
  home: () => 0,
  end: (_top, _page, full) => full,
};

export function ContextPopupOverlay() {
  const dims = useTerminalDims();
  const width = () => contextPopupWidth(dims().width);
  const rows = createMemo(() => contextPopupRows(workspace.contextPopup ?? { loading: false, error: "", data: null }, width()));
  let scrollRef: ScrollBoxRenderable | undefined;

  const scrollTo = (y: number): void => {
    if (!scrollRef) return;
    const max = Math.max(0, scrollRef.scrollHeight - scrollRef.height);
    scrollRef.scrollTo({ x: 0, y: Math.max(0, Math.min(max, y)) });
  };
  const handleKey = (event: KeyEvent): void => {
    if (event.name === "escape" || event.name === "q") {
      event.preventDefault();
      closeContextPopup();
      return;
    }
    if (event.name === "r") {
      event.preventDefault();
      void refreshContextPopup();
      return;
    }
    const target = SCROLL_KEYS[event.name];
    if (!scrollRef || !target) return;
    event.preventDefault();
    scrollTo(target(scrollRef.scrollTop, Math.max(1, scrollRef.height - 1), scrollRef.scrollHeight));
  };

  return (
    <Floating
      position="absolute"
      width="72%"
      height="90%"
      left="14%"
      top="5%"
      flexDirection="column"
      padding={1}
      overflow="hidden"
    >
      <box height={1} width="100%" overflow="hidden">
        <text fg={palette.accent}>{truncate("Context window · latest round + request composition", width())}</text>
      </box>
      <scrollbox
        ref={(element: ScrollBoxRenderable) => {
          scrollRef = element;
        }}
        flexGrow={1}
        minHeight={0}
        width="100%"
        scrollY
        stickyScroll
        stickyStart="top"
        overflow="hidden"
      >
        <For each={rows()}>{(item) => <PopupRow row={item} width={width()} />}</For>
      </scrollbox>
      <box height={1} width="100%" marginTop={1} overflow="hidden">
        <text fg={palette.fgDim}>{truncate(contextPopupFooter(width()), width())}</text>
      </box>
      <KeyTrap focused captureText onKeyDown={handleKey} />
    </Floating>
  );
}
