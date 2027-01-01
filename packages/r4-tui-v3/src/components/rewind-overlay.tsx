/**
 * Rewind menu (Claude-Code parity: Esc Esc on an empty prompt, or /rewind).
 * Lists earlier user prompts newest-first; Enter rolls back to the chosen one
 * (it returns to the input; sending replaces the conversation from there).
 */

import { For, createMemo, createSignal } from "solid-js";
import type { KeyEvent } from "@opentui/core";
import { workspace, actions, activeTab } from "../stores";
import { palette } from "../themes";
import { rewindCandidates } from "../lib/tui-parity";
import { KeyTrap } from "./key-trap";
import { FULL_WIDTH_OVERLAY_COLS, Floating } from "../ui/Floating";
import { useTerminalDims } from "../lib/terminal-dims";
import { wrapWords } from "../lib/help-rows";

const VISIBLE_ROWS = 10;
/** The fewest prompts the list shows on a short terminal. */
const MIN_VISIBLE_ROWS = 2;
/** Share of the terminal the menu takes, and where it starts. */
const MENU_WIDTH_SHARE = 0.7;
const MENU_TOP_SHARE = 0.15;
/** Rows beside the list and the foot: padding (2) and the title. */
const MENU_FIXED_ROWS = 3;

/** What Enter does, in the menu itself. */
export const REWIND_EFFECT = [
  "Enter: the prompt returns to the message box.",
  "Sending it replaces what came after it.",
] as const;

export const REWIND_KEYS = "Up/Down · Enter rewind here · Esc cancel";

/** Text cells of one menu row at this terminal width (the menu is 70% wide,
 * full width on a narrow terminal, with one cell of padding each side). */
export function rewindRowCols(termCols: number): number {
  const menu = termCols < FULL_WIDTH_OVERLAY_COLS ? termCols : Math.floor(termCols * MENU_WIDTH_SHARE);
  return Math.max(12, menu - 2);
}

/** The rows under the list, wrapped whole to the menu's width: what a
 * rewind does, then the keys (the first row was cut at 60 columns). */
export function rewindFootRows(termCols: number): string[] {
  const cols = rewindRowCols(termCols);
  return [...REWIND_EFFECT, REWIND_KEYS].flatMap((line) => wrapWords(line, cols));
}

/** Prompts listed at once, and the blank row above the list and the foot:
 * on a short terminal the foot rows keep their place, the list gives way,
 * then the blank rows. */
export function rewindLayout(termRows: number, footRows: number): { rows: number; gap: number } {
  const room = termRows - Math.floor(termRows * MENU_TOP_SHARE) - MENU_FIXED_ROWS - footRows;
  const gap = room >= MIN_VISIBLE_ROWS + 2 ? 1 : 0;
  return { gap, rows: Math.max(1, Math.min(VISIBLE_ROWS, room - 2 * gap)) };
}

/** ↑/Ctrl+P = -1, ↓/Ctrl+N = +1, anything else 0. */
function navDelta(event: KeyEvent): number {
  if (event.name === "down" || (event.name === "n" && event.ctrl)) return 1;
  if (event.name === "up" || (event.name === "p" && event.ctrl)) return -1;
  return 0;
}

export function RewindOverlay() {
  const [selected, setSelected] = createSignal(0);
  const items = createMemo(() => rewindCandidates(activeTab().chatMessages));
  const safe = createMemo(() => Math.min(selected(), Math.max(0, items().length - 1)));
  const dims = useTerminalDims();
  const foot = createMemo(() => rewindFootRows(dims().width));
  const layout = createMemo(() => rewindLayout(dims().height, foot().length));
  const listRows = () => layout().rows;
  const gap = () => layout().gap;
  const windowStart = createMemo(() => Math.max(0, safe() - listRows() + 1));
  const visible = createMemo(() => items().slice(windowStart(), windowStart() + listRows()));

  const close = () => {
    actions.closeRewindMenu();
    setSelected(0);
  };

  const choose = () => {
    const item = items()[safe()];
    setSelected(0);
    if (item) actions.rewindTo(item.index);
  };

  const handleKey = (event: KeyEvent) => {
    const move = navDelta(event);
    if (move !== 0) {
      event.preventDefault();
      setSelected((s) => Math.min(Math.max(s + move, 0), Math.max(0, items().length - 1)));
      return;
    }
    if (event.name === "return" || event.name === "enter") {
      event.preventDefault();
      choose();
      return;
    }
    if (event.name === "escape") {
      event.preventDefault();
      close();
    }
  };

  return (
    <Floating
      position="absolute"
      width="70%"
      height={listRows() + MENU_FIXED_ROWS + 2 * gap() + foot().length}
      left="15%"
      top="15%"
      flexDirection="column"
      padding={1}
      overflow="hidden"
    >
      <text fg={palette.accent} height={1}>
        Rewind to an earlier prompt ({items().length})
      </text>
      <box flexDirection="column" width="100%" height={listRows()} overflow="hidden" marginTop={gap()}>
        <For each={visible()}>
          {(item, idx) => {
            const isSel = () => windowStart() + idx() === safe();
            return (
              <box height={1} width="100%" backgroundColor={isSel() ? palette.bgHover : undefined}>
                <text fg={isSel() ? palette.fgBright : palette.fg}>
                  {`${isSel() ? "▸" : " "} #${item.index} ${item.preview}`}
                </text>
              </box>
            );
          }}
        </For>
      </box>
      {/* What a rewind discards, said before Enter (UX review 2026-12-30,
          rubric-09: the menu had no word on it). */}
      <box flexDirection="column" width="100%" flexShrink={0} marginTop={gap()}>
        <For each={foot()}>{(line) => <text fg={palette.fgDim} height={1}>{line}</text>}</For>
      </box>
      <KeyTrap focused={true} captureText onKeyDown={handleKey} />
    </Floating>
  );
}
