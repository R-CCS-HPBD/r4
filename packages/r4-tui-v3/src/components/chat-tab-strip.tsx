/**
 * Chat tab strip — opencode-v2-style parallel session tabs (2026-09-29).
 *
 * One row above the chat frame. Each tab: ⓪ ordinal + title + status glyph:
 *   ● busy (turn in flight, works in background)
 *   ! attention (approval/question/error landed while you were elsewhere)
 *   +N absorbed background events (informational badge, cleared on visit)
 * The title marquee-scrolls (ping-pong with dwell at both ends) when it does
 * not fit the tab's budget — only the ACTIVE tab animates; background tabs
 * ellipsize so the whole strip stays still except the cell you are looking
 * at. Titles follow the SERVER session name (fetched lazily; `chat N` is the
 * fallback for sessions without one yet).
 *
 * Mouse: click activates; click the × closes. Keys: Ctrl+N new, Alt+←/→
 * cycle, Ctrl+Alt+W close, Ctrl+Shift+T reopen (help overlay lists them).
 */

import { For, Show, createEffect, createSignal, onCleanup } from "solid-js";
import { actions, workspace } from "../stores";
import { palette } from "../themes";
import { useTerminalDims } from "../lib/terminal-dims";
import { chatColumnWidth } from "../lib/term-width";
import { paneBounds } from "../lib/pane-measure";
import { tabTitle } from "../tabs/model";
import { ellipsisSlice, marqueeMarkedSlice } from "../lib/marquee";
import { displayWidth } from "../lib/markdown-wrap";
import type { ChatTabMeta } from "../tabs/model";
import { decorativeInterval } from "../lib/motion";

const MARQUEE_TICK_MS = 250;
/** opencode's 224px ≈ 28 columns: beyond that, long titles marquee instead
 *  of letting one chat hog the strip. */
const TAB_CELL_MAX_COLS = 28;

function tabGlyph(tab: ChatTabMeta): { glyph: string; fg: string } {
  if (tab.needsAttention) return { glyph: " !", fg: palette.statusWarn };
  if (tab.busy) return { glyph: " ●", fg: palette.statusOk };
  return { glyph: "", fg: palette.fgDim };
}

/** Title budget inside a cell: ordinal + glyph + badge + paddings are chrome.
 *  Shared by the cell render AND the strip's marquee gate — one formula, no
 *  off-by-one drift between "should scroll" and "what actually shows". */
export function tabTitleBudget(cap: number, ordinal: number, tab: ChatTabMeta): number {
  const glyphLen = tab.needsAttention || tab.busy ? 2 : 0;
  const badgeLen = tab.absorbed > 0 ? String(tab.absorbed).length + 1 : 0;
  // Floor 1, not 4: a 4-column floor outgrew narrow cells (8 tabs at 70
  // columns) and the overflow clipped the × of every other cell.
  return Math.max(1, cap - String(ordinal).length - 1 - glyphLen - badgeLen - 1);
}

function TabCell(props: {
  tab: ChatTabMeta;
  ordinal: number;
  active: boolean;
  cap: number;
  tickMs: number;
}) {
  const glyph = () => tabGlyph(props.tab);
  const absorbed = () => (props.tab.absorbed > 0 ? `+${props.tab.absorbed}` : "");
  /** `N:` prefix + glyph + badge are fixed chrome; title scrolls inside the rest. */
  const titleCap = () => tabTitleBudget(props.cap, props.ordinal, props.tab);
  const titleText = () => tabTitle(props.tab, props.ordinal);
  /** The active tab among several stands in brackets: a mark that does not
   *  depend on its background shade (tui-classic-rubric-22). */
  const marked = () => props.active && workspace.chatTabs.length > 1;
  const title = () => {
    const raw = titleText();
    return props.active
      ? marqueeMarkedSlice(raw, titleCap(), props.tickMs)
      : ellipsisSlice(raw, titleCap());
  };
  return (
    <box
      height={1}
      maxWidth={props.cap + 2 + (marked() ? 1 : 0)}
      paddingLeft={marked() ? 0 : 1}
      backgroundColor={props.active ? palette.bgActive : undefined}
      onMouseDown={() => actions.tabActivate(props.tab.id)}
      flexDirection="row"
      flexShrink={1}
      overflow="hidden"
    >
      {/* Only the title may shrink: a squeezed row clipped the `N:` colon
          and the clickable × instead (stabilization 2026-10-21). */}
      <text flexShrink={0} fg={props.active ? palette.accent : palette.fgDim}>
        {`${marked() ? "[" : ""}${props.ordinal}:`}
      </text>
      <text fg={props.active ? palette.accent : glyph().fg}>{title()}</text>
      <Show when={glyph().glyph}>
        <text flexShrink={0} fg={glyph().fg}>{glyph().glyph}</text>
      </Show>
      <Show when={absorbed()}>
        <text flexShrink={0} fg={palette.fgDim}>{absorbed()}</text>
      </Show>
      <Show when={workspace.chatTabs.length > 1}>
        <box
          flexShrink={0}
          onMouseDown={(e) => {
            e.stopPropagation?.();
            void actions.tabClose(props.tab.id);
          }}
        >
          <text fg={props.active ? palette.statusErr : palette.fgDim}>×</text>
        </box>
      </Show>
      <Show when={marked()}>
        <text flexShrink={0} fg={palette.accent}>]</text>
      </Show>
    </box>
  );
}

const HINT_ONE_TAB = "1 tab · ctrl+n new · alt+←/→ switch";
const HINT_SWITCH = "alt+←/→ switch";
const HINT_SWITCH_KEYS = "alt+←/→";
/** Below this many columns per cell the switch hint gives up its word. */
const HINT_WORD_MIN_CAP = 10;

/** Strip chrome outside the cells: paddingLeft/Right (2) + "[+ new]" (7) +
 *  one gap={1} per child after the first (the cells, the button, the spacer
 *  and the hint) + the hint text + the active cell's two brackets (one is
 *  its paddingLeft, already priced in the cell; the other is 1 more). A
 *  strip without a hint has no hint child, so neither its text nor its gap. */
function stripChrome(count: number, hintCols: number): number {
  const hint = hintCols > 0 ? hintCols + 1 : 0;
  return 2 + 7 + (count + 1) + hint + (count > 1 ? 1 : 0);
}

/** `N:` + one title column + ×. */
const TAB_CELL_MIN_COLS = 4;

/** The cap the row has room for with this hint, before the floor. */
function roomPerCell(col: number, count: number, hintCols: number): number {
  const avail = Math.max(10, col - stripChrome(count, hintCols));
  return Math.floor(avail / count) - 1;
}

function capWithHint(col: number, count: number, hintCols: number): number {
  return Math.max(TAB_CELL_MIN_COLS, Math.min(TAB_CELL_MAX_COLS, roomPerCell(col, count, hintCols)));
}

/** The strip's key hint. The switch keys stay on the row for as long as
 *  there is more than one tab, which is when they are needed (UX review
 *  2026-12-30, tui-classic-persona-22); a crowded strip drops the word,
 *  not the keys. Only where the keys would take the last title column of
 *  every tab ("1:×  2:×", 8 tabs at 60 columns) does the hint go: the row
 *  is no use as a list of tabs without one. */
export function stripHint(col: number, tabCount: number): string {
  const count = Math.max(1, tabCount);
  if (count <= 1) return HINT_ONE_TAB;
  if (roomPerCell(col, count, HINT_SWITCH.length) >= HINT_WORD_MIN_CAP) return HINT_SWITCH;
  return roomPerCell(col, count, HINT_SWITCH_KEYS.length) >= TAB_CELL_MIN_COLS ? HINT_SWITCH_KEYS : "";
}

/** Per-cell cap: every chrome column is priced in, so the row never
 *  overflows — it did by ~2 columns per tab (each cell's paddingLeft and
 *  gap were unpriced), and the squeeze clipped `N:` and × (2026-10-21). A
 *  cell renders cap + its paddingLeft. */
export function stripTabCap(col: number, tabCount: number): number {
  const count = Math.max(1, tabCount);
  return capWithHint(col, count, stripHint(col, count).length);
}

export function ChatTabStrip() {
  const dims = useTerminalDims();
  const [tickMs, setTickMs] = createSignal(0);
  /** Even budget per tab, hard-capped like opencode's strip; the pane-aware
   *  chat column keeps the math honest on narrow terminals. */
  // Same column as the chat cells: a dragged pane (paneWidthOverride) and
  // the measured dock narrow it below the default estimate (w3-tui #2).
  const column = () =>
    chatColumnWidth(dims().width, workspace.paneView !== null, workspace.paneWidthOverride, paneBounds());
  const perTabCap = () => stripTabCap(column(), workspace.chatTabs.length);
  /** Stillness rule: animate ONLY while the active title overflows its cell. */
  const activeOverflows = () => {
    const idx = workspace.chatTabs.findIndex((t) => t.id === workspace.activeChatTabId);
    if (idx < 0) return false;
    const tab = workspace.chatTabs[idx]!;
    return displayWidth(tabTitle(tab, idx + 1)) > tabTitleBudget(perTabCap(), idx + 1, tab);
  };
  createEffect(() => {
    if (!activeOverflows()) return;
    const id = decorativeInterval(() => setTickMs((t) => t + MARQUEE_TICK_MS), MARQUEE_TICK_MS);
    onCleanup(() => clearInterval(id));
  });
  return (
    <box
      height={1}
      width="100%"
      flexDirection="row"
      overflow="hidden"
      gap={1}
      paddingLeft={1}
      paddingRight={1}
    >
      <For each={workspace.chatTabs}>
        {(tab, i) => (
          <TabCell
            tab={tab}
            ordinal={i() + 1}
            active={tab.id === workspace.activeChatTabId}
            cap={perTabCap()}
            tickMs={tickMs()}
          />
        )}
      </For>
      <box height={1} onMouseDown={() => actions.tabCreate()}>
        <text fg={palette.fgDim}>[+ new]</text>
      </box>
      <box flexGrow={1} />
      {/* One tab: the hint teaches the tab keys. Several: the switch keys
          stay (lib above); the cap prices the hint in, so it never clips.
          No hint, no child: an empty text still took a column and a gap. */}
      <Show when={stripHint(column(), workspace.chatTabs.length)}>
        {(hint) => <text flexShrink={0} fg={palette.fgDim}>{hint()}</text>}
      </Show>
    </box>
  );
}
