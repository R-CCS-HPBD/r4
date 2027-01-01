/**
 * The footer while a setup overlay has the keys (the theme picker, the
 * source switcher, the tour, the palette, the connect wizard). Pure.
 *
 * UX review 2026-12-30, rubric-07: the overlay drew its own key legend and
 * the footer under it kept the chat's keys (`^K sessions · ? help`), which
 * do nothing there: the overlay keeps every key. So the footer names the
 * one key the shell itself answers, Esc, in the vocabulary's words, and no
 * help key (F1 and `?` are the overlay's too). The overlay's legend is
 * then the one legend on screen.
 */

import { KEY } from "../keys-vocab";
import { type PaneChrome, paneFooterRow } from "../pane";
import type { Screen } from "../state/screen";

/** What Esc does under an overlay: it closes it, or leaves a step of its
 * own first (a pending confirm, `Classic.ownsEscape`). */
export function overlayKeys(ownsEscape: boolean): readonly string[] {
  return [ownsEscape ? KEY.back : KEY.close];
}

/** `screen` with the footer of an overlay: the model, the mode, the
 * exceptions and `keys`; no key of the chat, no help key. Rows above the
 * footer row (a wrapped toast) stay, and the row then repeats no toast. */
export function overlayFooter(screen: Screen, keys: readonly string[], chrome: PaneChrome, width: number): Screen {
  const above = screen.footer.slice(0, -1);
  const row = paneFooterRow({ keys, help: "" }, above.length > 0 ? { ...chrome, toast: "" } : chrome, width);
  return { ...screen, footer: [...above, row] };
}
