/**
 * Where the Agent top bar puts its controls at a given width (review
 * 2026-12-30, D7: no control may become unreachable; prefer wrapping or an
 * overflow menu over clipping).
 *
 * The bar never clips. From widest to narrowest:
 *  - one line: tabs, project, mode, New chat, Help, Reload, Restart agent;
 *  - stacked: project and mode move to a second line;
 *  - compact: Help, Reload and Restart agent go into one labelled "More"
 *    menu. "New chat" is on the bar at every width;
 *  - below the default side-bar width "More" shows its sign only (it keeps
 *    its name for assistive technology and as a tooltip), so tabs, New chat
 *    and More still share line 1.
 *
 * The menu opens inside the view whatever line its button wrapped to.
 */

export type TopBarAction = 'help' | 'reload' | 'restart' | 'context';

export interface TopBarActionSpec {
  id: TopBarAction;
  /** Visible text, on the bar and in the menu. */
  label: string;
  /** Accessible name and tooltip: what the control does. */
  name: string;
  /** Decoration only; never the control's name. */
  glyph: string;
}

/** Two different actions never share one sign: each has its own words. */
export const TOPBAR_ACTIONS: readonly TopBarActionSpec[] = [
  { id: 'help', label: 'Help', name: 'Help: what this view can do, and its keys', glyph: '?' },
  { id: 'reload', label: 'Reload', name: 'Reload sessions and models', glyph: '⟳' },
  { id: 'restart', label: 'Restart agent', name: 'Restart the agent process', glyph: '' },
];

/** "Project and mode": listed in "More" when the view is too short for the
 * bar's second line (VS Code's smallest pane is 120 px high). Choosing it
 * shows the project picker and the mode buttons over the view, so neither
 * is out of reach at any size (D7). */
export const TOPBAR_CONTEXT_ACTION: TopBarActionSpec = {
  id: 'context',
  label: 'Project and mode',
  name: 'Choose the research project and the interaction mode',
  glyph: '',
};

/** The words and name of one bar action. */
export function topbarActionSpec(id: TopBarAction): TopBarActionSpec {
  return TOPBAR_ACTIONS.find((action) => action.id === id) ?? TOPBAR_CONTEXT_ACTION;
}

/** Below this height the bar is one line only. */
export const TOPBAR_SHORT_BELOW = 200;

/** Below this width project and mode take their own line. */
export const TOPBAR_STACK_BELOW = 900;
/** Below this width the secondary actions collapse into "More". */
export const TOPBAR_COMPACT_BELOW = 560;

/** Below this width "More" is its sign only: with the word, tabs + New chat +
 * More need about 322 px (see `TOPBAR_LINE1`), more than a 300 px side bar. */
export const TOPBAR_MORE_WORD_BELOW = 340;

/** Widths measured in the running view (px, compact tabs, 13 px UI font):
 * what `TOPBAR_MORE_WORD_BELOW` is derived from. */
export const TOPBAR_LINE1 = {
  /** Left + right padding of the bar. */
  padding: 16,
  gap: 4,
  tabs: 158,
  newChat: 75,
  moreWord: 65,
  moreSign: 30,
} as const;

/** Whether controls of these widths share one line of a bar that wide. */
export function fitsOneLine(viewWidth: number, widths: readonly number[]): boolean {
  const gaps = Math.max(0, widths.length - 1) * TOPBAR_LINE1.gap;
  const needed = widths.reduce((sum, width) => sum + width, 0) + gaps + TOPBAR_LINE1.padding;
  return needed <= viewWidth;
}

export interface TopBarLayout {
  /** Project picker and mode segment on their own line. */
  stacked: boolean;
  /** Secondary actions are in the "More" menu. */
  compact: boolean;
  /** "More" shows the word beside its sign (false: the sign only). */
  moreWord: boolean;
  /** The view is too short for the second line: project and mode are not
   * on the bar; "More" lists "Project and mode", which shows them. */
  contextInMenu: boolean;
  /** Always on the bar. */
  primary: readonly ['newChat'];
  /** Secondary actions shown on the bar, with their text. */
  inline: TopBarAction[];
  /** Secondary actions listed in the "More" menu. */
  overflow: TopBarAction[];
}

/** A width that is not known yet (first paint) is laid out as the narrowest:
 * nothing can be clipped before the first measurement. */
export function topbarLayout(width: number, height: number = Number.NaN): TopBarLayout {
  const known = measured(width);
  const stacked = !known || width < TOPBAR_STACK_BELOW;
  // On one line project and mode are part of line 1, whatever the height.
  const contextInMenu = stacked && measured(height) && height < TOPBAR_SHORT_BELOW;
  const compact = contextInMenu || !known || width < TOPBAR_COMPACT_BELOW;
  const ids: TopBarAction[] = TOPBAR_ACTIONS.map((action) => action.id);
  return {
    stacked,
    compact,
    moreWord: known && width >= TOPBAR_MORE_WORD_BELOW,
    contextInMenu,
    primary: ['newChat'],
    inline: compact ? [] : ids,
    overflow: menuActions(compact, contextInMenu, ids),
  };
}

/** A size the view has reported (not the first paint's unknown). */
function measured(px: number): boolean {
  return Number.isFinite(px) && px > 0;
}

/** What "More" lists: "Project and mode" first when the bar cannot show them. */
function menuActions(compact: boolean, contextInMenu: boolean, ids: TopBarAction[]): TopBarAction[] {
  if (!compact) return [];
  return contextInMenu ? [TOPBAR_CONTEXT_ACTION.id, ...ids] : ids;
}

/** Next index for ↑/↓/Home/End in the "More" menu (wraps); null = not a
 * navigation key. */
export function menuMove(key: string, index: number, count: number): number | null {
  if (count <= 0) return null;
  if (key === 'ArrowDown') return (index + 1) % count;
  if (key === 'ArrowUp') return (index - 1 + count) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return null;
}

/** Space kept between the "More" menu and the edges of the view. */
export const MENU_MARGIN = 4;

export interface MenuAnchor {
  left: number;
  right: number;
  bottom: number;
}

/** Where the "More" menu opens (viewport px): under its button, its right
 * edge on the button's, moved as far as needed to lie inside the view. When
 * "More" has wrapped to the start of a line the menu opens to the right of
 * it, not off the left edge. With the view's height, also how tall the menu
 * may be (it scrolls inside): its last item is never below a short pane. */
export function menuPosition(
  anchor: MenuAnchor,
  menuWidth: number,
  viewWidth: number,
  viewHeight?: number,
): { top: number; left: number; maxHeight?: number } {
  const farthest = Math.max(MENU_MARGIN, viewWidth - menuWidth - MENU_MARGIN);
  const wanted = anchor.right - menuWidth;
  const top = anchor.bottom + 2;
  const left = Math.min(Math.max(wanted, MENU_MARGIN), farthest);
  if (viewHeight === undefined) return { top, left };
  return { top, left, maxHeight: Math.max(MENU_ITEM_HEIGHT, viewHeight - top - MENU_MARGIN) };
}

/** One menu row (px): the least height a menu is given. */
export const MENU_ITEM_HEIGHT = 28;

/** Mode names as the bar's buttons show them. */
export const MODE_WORDS: Record<string, string> = { agent: 'Auto', plan: 'Plan', ask: 'Ask' };

/** The footer's "mode: Auto" (short panes only): nothing without a chat or
 * while the agent is gone, when no mode applies. */
export function footerModeWord(status: string, mode: string | undefined): string {
  if (!mode || status === 'disconnected') return '';
  return `mode: ${MODE_WORDS[mode] ?? mode}`;
}
