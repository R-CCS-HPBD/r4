/**
 * Fuzzy command palette.
 *
 * OpenTUI: one `<text>` per row — sibling texts overpaint.
 */

import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import fuzzysort from "fuzzysort";
import { actions, activeTab, workspace } from "../stores";
import { palette } from "../themes";
import { getCommands, runCommand } from "../commands";
import { loadSlashCatalog, localSlashCommands } from "../commands/slash";
import {
  buildSlashPaletteCommands,
  exactRowFirst,
  paletteCompletion,
  paletteEnterAction,
  paletteExactRowId,
  paletteFooter,
  paletteHighlightOff,
  paletteQueryMode,
  paletteTypedLine,
} from "../lib/slash-palette";
import { adjustListWindow } from "../lib/list-window";
import { truncate } from "../lib/text";
import { termWidth } from "../lib/term-width";
import type { KeyEvent } from "@opentui/core";
import { Floating } from "../ui/Floating";
import { useTerminalDimensions } from "@opentui/solid";

/** One palette row. The highlighted row starts with ▸: the highlight is
 * not carried by colour alone, and the footer's "the ▸ row" names it. */
export function formatPaletteLine(shortcut: string | undefined, title: string, namespace: string, selected = false): string {
  const sc = shortcut ? `[${shortcut}]` : "   ";
  const mark = selected ? "▸" : " ";
  // A slash row's group (`slash/ui`) is the catalog's own word and no
  // screen says what it is (UX review 2026-12-30, tui-next-rubric-08):
  // the row ends with its title.
  const tag = namespace.startsWith("slash/") ? "" : namespace;
  // Overlay is 50% of the terminal — the cap tracks it (was fixed 56).
  return truncate(`${mark} ${sc} ${title}  ${tag}`.trimEnd(), Math.max(56, Math.floor(termWidth() * 0.5) - 8));
}

// HEIGHT BUDGET (keep in sync with the outer box below): Yoga sizes boxes
// border-inclusive, so maxHeight must cover border 2 + padding 2 +
// input row (1 + margin 1) + footer row 1 = 7 chrome rows plus the list
// rows (rowCap). Content beyond maxHeight is clipped by overflow="hidden" —
// footer/last rows vanish with no margin to the border (follow-up user
// report). rowCap = maxHeight - CHROME keeps the footer row ALWAYS inside
// the box.
const PALETTE_MAX_HEIGHT = 24;
const PALETTE_CHROME_ROWS = 7;
/** Rows below the card kept clear: the status bar and one spare row. */
const PALETTE_BOTTOM_CLEAR = 2;
const PALETTE_MIN_ROWS = 1;

/**
 * The card's height and list rows for a terminal `termRows` tall. The card
 * sits at top 20%, so a fixed 24-row card ran past the bottom of terminals
 * under ~29 rows: it painted over the status bar, hid its range footer and
 * let Enter run a selected row nobody could see (80x24, 60x20 —
 * stabilization 2026-10-21, resize-render#5).
 */
export function paletteHeightBudget(termRows: number): { maxHeight: number; rowCap: number } {
  const room = termRows - Math.floor(termRows * 0.2) - PALETTE_BOTTOM_CLEAR;
  const maxHeight = Math.max(PALETTE_CHROME_ROWS + PALETTE_MIN_ROWS, Math.min(PALETTE_MAX_HEIGHT, room));
  return { maxHeight, rowCap: maxHeight - PALETTE_CHROME_ROWS };
}

type NavStep = (selected: number, rowCap: number, last: number) => number;

/** Palette navigation keys (`C-x` = Ctrl+x); a Ctrl chord with no entry of
 * its own falls back to the plain key (Ctrl+Down moves like Down). */
const NAV_KEYS: Record<string, NavStep> = {
  down: (s) => s + 1,
  "C-n": (s) => s + 1,
  up: (s) => s - 1,
  "C-p": (s) => s - 1,
  pageup: (s, cap) => s - cap,
  "C-b": (s, cap) => s - cap,
  pagedown: (s, cap) => s + cap,
  "C-f": (s, cap) => s + cap,
  home: () => 0,
  "C-a": () => 0,
  end: (_s, _cap, last) => last,
  "C-e": (_s, _cap, last) => last,
};

function navStepFor(event: KeyEvent): NavStep | undefined {
  return (event.ctrl ? NAV_KEYS[`C-${event.name}`] : undefined) ?? NAV_KEYS[event.name];
}

export function CommandPaletteOverlay() {
  // V4 S2: single command surface — seed carries "/"/prefix when opened from
  // chat input or by a view (workflows pane seeds research verbs). Sync reactively
  // (mount timing vs seed-write ordering must not matter).
  const [query, setQuery] = createSignal("");
  // The merged catalog (local rows + the companion's list_slash_commands),
  // as the slash bar uses: with local rows only, a companion-only command
  // (/export, /artifact, /run, …) typed here ended in "No commands match."
  // (pty journey pin, fixed 2026-10-18). Local rows show until it loads.
  const [slashEntries, setSlashEntries] = createSignal(localSlashCommands());
  onMount(() => {
    void loadSlashCatalog().then((entries) => setSlashEntries(entries));
  });
  const [selected, setSelected] = createSignal(0);
  // D2: a palette opened by typing "/" (a seed, even an empty one) holds a
  // command being typed; Ctrl+P (no seed) is a search over the rows.
  const [slashMode, setSlashMode] = createSignal(false);
  // The highlight was moved by a navigation key since the last edit: that
  // row is then what Enter runs, whatever the text says.
  const [moved, setMoved] = createSignal(false);
  // Enter was refused (no such command): the footer turns into the notice
  // and Esc hands the typed text back to the composer.
  const [refused, setRefused] = createSignal(false);
  createEffect(() => {
    const seed = workspace.commandPaletteSeed;
    if (seed !== null) {
      setQuery(seed);
      setSelected(0);
      setSlashMode(true);
    }
  });

  const results = createMemo(() => {
    // D2: slash verbs folded in; a leading `!` in the query reveals hidden ones.
    const mode = paletteQueryMode(query());
    const slash = buildSlashPaletteCommands(
      slashEntries(),
      { dispatch: (line) => actions.dispatchSlashFromChat(line), insertDraft: (text) => void actions.promptSlashArgs(text) },
      { includeHidden: mode.includeHidden },
    );
    const commands = [...getCommands(), ...slash];
    if (!mode.search) return commands;
    const hits = fuzzysort
      .go(mode.search, commands, { keys: ["title", (c) => c.id.replace(":", " ")] })
      .map((r) => r.obj);
    // An exact command name runs its own row: show that row first, so the
    // highlight and what Enter runs are one row.
    return exactRowFirst(hits, paletteExactRowId(query(), slashEntries()));
  });

  const safeSelected = createMemo(() => {
    const max = Math.max(0, results().length - 1);
    return Math.min(selected(), max);
  });

  // Bounded scrolling window: rows beyond the panel height were clipped AND
  // unreachable — the selection walked into invisible rows (user report).
  // Edge-follow window keeps the selected row on screen; footer shows range.
  // The card's height follows the terminal (paletteHeightBudget).
  const dims = useTerminalDimensions();
  const budget = createMemo(() => paletteHeightBudget(dims().height || 40));
  const rowCap = () => budget().rowCap;
  const [offset, setOffset] = createSignal(0);
  const win = createMemo(() =>
    adjustListWindow(results().length, safeSelected(), offset(), rowCap()),
  );
  const shown = createMemo(() => results().slice(win().start, win().end));

  /** Move selection and persist the window offset that keeps it visible. */
  const moveSelection = (idx: number) => {
    const next = Math.min(Math.max(idx, 0), Math.max(0, results().length - 1));
    setSelected(next);
    setMoved(true);
    setOffset(adjustListWindow(results().length, next, offset(), rowCap()).offset);
  };

  const close = () => {
    actions.closeCommandPalette();
    setQuery("");
    setSelected(0);
    setOffset(0);
    setMoved(false);
    setRefused(false);
    setSlashMode(false);
  };

  /** A new text: the highlight returns to the first row and is the list's. */
  const editQuery = (value: string) => {
    setQuery(value);
    setSelected(0);
    setOffset(0);
    setMoved(false);
    setRefused(false);
  };

  // Esc (the keymap's modal layer closes the palette, so this is the
  // unmount): after a refused Enter the typed command goes back to the
  // composer (decision D2/D3). It is the user's text, to correct or drop.
  // Only a command typed from the composer goes back: the words of a Ctrl+P
  // search are not a command, and a draft waiting in the composer is never
  // replaced (decision D3).
  onCleanup(() => {
    const typed = paletteQueryMode(query()).search.replace(/^[/]/, "").trim();
    const composerFree = !(activeTab().chatDraft ?? "").trim();
    // The trailing blank keeps it a composer draft: a bare "/name" there
    // opens this palette again.
    if (refused() && slashMode() && composerFree && typed) actions.setPendingChatDraft(`/${typed} `);
  });

  /** What Enter does now (also what the footer says). */
  const enterAction = createMemo(() => {
    const rows = results();
    return paletteEnterAction(query(), slashEntries(), rows.map((c) => c.id), rows[safeSelected()]?.id, {
      slash: slashMode(),
      moved: moved(),
    });
  });

  /** Tab: the highlighted command's name becomes the text (never runs). */
  const completeSelection = () => {
    const name = paletteCompletion(results()[safeSelected()]?.id, enterAction());
    if (name) editQuery(name);
  };

  const runSelection = async (id: string) => {
    // Slash palette entries carry their own run closure (registry is keymap-only).
    if (id.startsWith("slash:")) {
      const cmd = results().find((c) => c.id === id);
      // BUG FIX: a typed line like "mode chat" must dispatch "/mode chat" —
      // the selected row's no-arg run() would silently drop the args.
      const typed = cmd ? paletteTypedLine(query(), cmd.id.slice(6)) : null;
      if (typed) {
        void actions.dispatchSlashFromChat(typed, { typed: true });
      } else if (cmd) {
        void cmd.run();
      }
      close();
      return;
    }
    const result = await runCommand(id);
    if (result.kind === "error") {
      actions.sendSystemNotice(result.message);
    }
    close();
  };

  /** Enter: the typed command as typed, the highlighted row, or (no such
   * command) nothing but the notice (paletteEnterAction). */
  const runEnter = () => {
    const action = enterAction();
    if (!action) return;
    if ("suggest" in action) {
      setRefused(true);
    } else if ("line" in action) {
      void actions.dispatchSlashFromChat(action.line, { typed: true });
      close();
    } else {
      void runSelection(action.id);
    }
  };

  const footer = createMemo(() => {
    const total = results().length;
    return paletteFooter({
      action: enterAction(),
      range: total > 0 ? `${win().start + 1}–${win().end} of ${total}` : "",
      // 50% card, border 2 + padding 2.
      width: Math.max(20, Math.floor((dims().width || 120) * 0.5) - 4),
      refused: refused(),
    });
  });
  const highlightOff = () => paletteHighlightOff(enterAction());
  /** Warning colours only for the "no such command" notice. */
  const footerColour = () => {
    const action = enterAction();
    if (!(action && "suggest" in action)) return palette.fgDim;
    return refused() ? palette.statusErr : palette.statusWarn;
  };

  const handleKey = (event: KeyEvent) => {
    const step = navStepFor(event);
    if (step) {
      event.preventDefault();
      // With no row highlighted the first arrow lands on the first row.
      moveSelection(step(highlightOff() ? -1 : safeSelected(), rowCap(), results().length - 1));
    } else if (event.name === "return" || event.name === "enter") {
      event.preventDefault();
      runEnter();
    } else if (event.name === "tab") {
      event.preventDefault();
      completeSelection();
    } else if (event.name === "escape") {
      event.preventDefault();
      close();
    }
  };

  return (
    <Floating
      position="absolute"
      width="50%"
      minHeight={Math.min(10, budget().maxHeight)}
      maxHeight={budget().maxHeight}
      left="25%"
      top="20%"
      flexDirection="column"
      padding={1}
      overflow="hidden"
    >
      <box flexDirection="row" gap={1} alignItems="center" height={1} marginBottom={1} overflow="hidden">
        <text fg={palette.accent}>›</text>
        <input
          placeholder="Type a command..."
          value={query()}
          width="100%"
          focused={true}
          onInput={editQuery}
          onKeyDown={handleKey}
          backgroundColor={palette.msgUserBg}
          textColor={palette.fgBright}
          cursorColor={palette.accent}
        />
      </box>
      <box flexDirection="column" overflow="hidden" flexGrow={1}>
        <For each={shown()}>
          {(cmd, idx) => {
            const isSel = () => !highlightOff() && win().start + idx() === safeSelected();
            return (
              <box
                width="100%"
                height={1}
                overflow="hidden"
                backgroundColor={isSel() ? palette.bgHover : undefined}
                onMouseDown={() => void runSelection(cmd.id)}
              >
                <text fg={isSel() ? palette.fgBright : palette.fg}>
                  {formatPaletteLine(cmd.shortcut, cmd.title, cmd.namespace, isSel())}
                </text>
              </box>
            );
          }}
        </For>
        <Show when={results().length === 0}>
          <box height={1} overflow="hidden">
            <text fg={palette.fgDim}>No commands match.</text>
          </box>
        </Show>
      </box>
      {/* Window range, keys, and what Enter does with this text and
          highlight; the "no such command" notice when it would do nothing. */}
      <Show when={footer()}>
        <box height={1} overflow="hidden">
          <text fg={footerColour()}>
            {footer()}
          </text>
        </box>
      </Show>
    </Floating>
  );
}
