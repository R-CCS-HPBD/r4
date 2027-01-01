/**
 * F12 / Ctrl+Shift+H / /help help overlay (L3 wave).
 *
 * ONE canonical reference surface. Every other help-ish line (the hint row
 * above the message box, settings stubs) points here; the copy never drifts
 * because the command list re-derives from the live command table and the
 * keys legend is the only one the console ships.
 *
 * UX review 2026-12-30 (tui-classic-rubric-24): it opens on "On this
 * screen" (what the message box, the waiting card or the open pane can do
 * at the moment help was opened), every row is wrapped to the overlay's
 * width (rows were cut at the right edge), and typing searches it: the
 * rows that contain the typed text stay. Esc clears a search, then closes.
 *
 * FULL help, nothing truncated: one row per command (with help text +
 * subcommand rows) inside a scrollbox; vertical room comes from scrolling
 * (↑↓/PgUp/PgDn/Home/End/wheel), not from hiding.
 */

import { For, Show, createMemo, createSignal, onCleanup, onMount, untrack } from "solid-js";
import type { KeyEvent, ScrollBoxRenderable } from "@opentui/core";
import { actions, workspace } from "../stores";
import { palette } from "../themes";
import {
  PROJECT_SUBCOMMANDS,
  loadSlashCatalog,
  localSlashCommands,
  type SlashCommandEntry,
} from "../commands/slash";
import { getRegisteredBindings } from "../keymap";
import { groupBindings, whichKeyRows } from "../lib/which-key";
import type { WhichKeyInput } from "../lib/which-key";
import { buildHelpRows, type HelpRow } from "../lib/help-rows";
import { KeyTrap, keyTrapInsertChar } from "./key-trap";
import { currentHelpContext } from "./help-context";
import { clearHelpSearch, helpSearch, setHelpSearch } from "../lib/help-search";
import { useTerminalDims } from "../lib/terminal-dims";
import { newlineHint } from "../lib/kitty-keys";
import { useRenderer } from "@opentui/solid";
import { FULL_WIDTH_OVERLAY_COLS, Floating } from "../ui/Floating";

function OneLine(props: { fg?: string; children: string }) {
  return (
    <box height={1} overflow="hidden">
      <text fg={props.fg ?? palette.fg}>{props.children}</text>
    </box>
  );
}

function rowFg(tone: HelpRow["tone"]): string {
  if (tone === "accent") return palette.accent;
  if (tone === "dim") return palette.fgDim;
  return palette.fg;
}

/** Share of the terminal's width the overlay takes (full below
 * FULL_WIDTH_OVERLAY_COLS, ui/Floating). */
const OVERLAY_WIDTH_SHARE = 0.86;
/** Padding (2) and the scroll bar's column and its gap (2). */
const OVERLAY_CHROME_COLS = 4;

/** Cells a help row may take at this terminal width. */
export function helpRowCols(termCols: number): number {
  const overlay = termCols < FULL_WIDTH_OVERLAY_COLS ? termCols : Math.floor(termCols * OVERLAY_WIDTH_SHARE);
  return Math.max(16, overlay - OVERLAY_CHROME_COLS);
}

/** The search line and the footer, by what is typed. */
export function helpSearchLine(filter: string): string {
  return filter ? `Search: ${filter}▏` : "Search: type a word (job, Esc, model…)";
}

export function helpFooter(filter: string, cols: number): string {
  const esc = filter ? "Esc clears the search" : "Esc closes";
  const full = `type to search · ↑↓ PgUp/PgDn Home/End scroll · ${esc}`;
  return full.length <= cols ? full : `type to search · ↑↓ scroll · ${esc}`;
}

/** The search text after one key: a character is added, Backspace takes
 * one away, Ctrl+U takes all; null when the key is not a search key. */
export function helpFilterAfterKey(filter: string, event: KeyEvent): string | null {
  const name = event.name ?? "";
  if (name === "backspace") return filter.slice(0, -1);
  if (event.ctrl && name === "u") return "";
  const char = keyTrapInsertChar(event);
  // A leading space searches nothing: Space keeps its place in a phrase only.
  if (!char || (char === " " && !filter)) return null;
  return filter + char;
}

/** Below this many terminal rows help gives every row it can to the list:
 * at 80x12 three rows of it showed, two of them the title and a blank, so
 * a search showed a heading and no match (UX review 2026-12-30, rubric-24). */
export const HELP_COMPACT_ROWS = 16;

/** The overlay's place: the whole height on a short terminal. */
function overlayPlace(compact: boolean): { top: number | `${number}%`; height: `${number}%`; padding: number } {
  return compact ? { top: 0, height: "100%", padding: 0 } : { top: "6%", height: "88%", padding: 1 };
}

/** Scroll target per key, from the current offset and page height. */
const SCROLL_KEYS: Record<string, (top: number, page: number, full: number) => number> = {
  up: (top) => top - 1,
  down: (top) => top + 1,
  pageup: (top, page) => top - page,
  pagedown: (top, page) => top + page,
  home: () => 0,
  end: (_top, _page, full) => full,
};

function HelpOverlayInner() {
  // Local table first (synchronous); upgrade to the merged local+companion
  // catalog when the bridge answers. Offline/test rigs stay on the local
  // table — loadSlashCatalog falls back to it on failure, never rejects
  // into the overlay.
  const [entries, setEntries] = createSignal<SlashCommandEntry[]>(localSlashCommands());
  onMount(() => {
    void loadSlashCatalog()
      .then((list) => {
        if (list.length > 0) setEntries(list);
      })
      .catch(() => {});
  });

  // The full key table: searched by the filter, never capped.
  const keyRows = createMemo(() =>
    whichKeyRows(
      groupBindings(getRegisteredBindings() as WhichKeyInput[]),
      Number.MAX_SAFE_INTEGER,
    ),
  );

  const renderer = useRenderer();
  const dims = useTerminalDims();
  // Where help was opened: read once, so the first section does not change
  // under the reader when a reply ends behind the overlay.
  const context = untrack(() => currentHelpContext(newlineHint(renderer.capabilities?.kitty_keyboard === true)));
  // The search text is shared with the keymap's Esc layer (lib/help-search).
  const filter = helpSearch;
  const setFilter = setHelpSearch;
  setFilter("");
  onCleanup(() => setFilter(""));
  const cols = () => helpRowCols(dims().width);
  const compact = () => dims().height < HELP_COMPACT_ROWS;

  const rows = createMemo(() =>
    buildHelpRows({
      entries: entries(),
      keyRows: keyRows(),
      projectSubs: PROJECT_SUBCOMMANDS,
      context,
      filter: filter(),
      width: cols(),
      compact: compact(),
    }),
  );

  let scrollRef: ScrollBoxRenderable | undefined;
  const scrollTo = (y: number) => {
    if (!scrollRef) return;
    const max = Math.max(0, scrollRef.scrollHeight - scrollRef.height);
    scrollRef.scrollTo({ x: 0, y: Math.max(0, Math.min(max, y)) });
  };
  /** Esc clears a search first; with none it closes help, alone: never the
   * running turn or the pane underneath. */
  const onEscape = () => {
    if (!clearHelpSearch()) actions.closeHelp();
  };
  const onSearchKey = (event: KeyEvent): boolean => {
    const next = helpFilterAfterKey(filter(), event);
    if (next === null) return false;
    event.preventDefault();
    setFilter(next);
    scrollTo(0);
    return true;
  };
  const onKey = (event: KeyEvent) => {
    const name = event.name ?? "";
    if (name === "escape") {
      event.preventDefault();
      onEscape();
      return;
    }
    const target = SCROLL_KEYS[name];
    if (!scrollRef || !target) {
      onSearchKey(event);
      return;
    }
    event.preventDefault();
    scrollTo(target(scrollRef.scrollTop, Math.max(1, scrollRef.height - 1), scrollRef.scrollHeight));
  };

  return (
    <Floating
      position="absolute"
      width="86%"
      left="7%"
      {...overlayPlace(compact())}
      title="help"
      flexDirection="column"
    >
      <box height={1} flexShrink={0} width="100%" overflow="hidden">
        <text fg={filter() ? palette.fgBright : palette.fgDim}>{helpSearchLine(filter())}</text>
      </box>
      <scrollbox
        ref={(el: ScrollBoxRenderable) => {
          scrollRef = el;
        }}
        flexGrow={1}
        minHeight={0}
        width="100%"
        scrollY
        stickyScroll
        stickyStart="top"
        overflow="hidden"
      >
        <For each={rows()}>
          {(row) => <OneLine fg={rowFg(row.tone)}>{row.text}</OneLine>}
        </For>
      </scrollbox>
      <box height={1} flexShrink={0} width="100%" marginTop={compact() ? 0 : 1} overflow="hidden">
        <text fg={palette.fgDim}>{helpFooter(filter(), cols())}</text>
      </box>
      {/* Out of the flow: the trap takes no row from the list. */}
      <box position="absolute" height={1} width={1} overflow="hidden">
        <KeyTrap focused captureText onKeyDown={onKey} />
      </box>
    </Floating>
  );
}

export function HelpOverlay() {
  return (
    <Show when={workspace.helpOpen}>
      <HelpOverlayInner />
    </Show>
  );
}
