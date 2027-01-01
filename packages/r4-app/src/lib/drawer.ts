/**
 * Escape and the Workspace drawer (narrow screens). Escape closes the open
 * drawer from the page itself, from inside the drawer (the Sidebar's own
 * handler calls `escape`), and from the bar above it, which holds the
 * drawer's button: that is where the focus is right after opening
 * (verified 2027-01-01: Escape did nothing there, nor on Project). The
 * focus then goes to the button.
 */

import { useCallback, useEffect, useRef } from "react";

const BAR = ".r4-app-bar";
const DRAWER = ".r4-app-sidebar";
const BUTTON = ".r4-app-menu";

/** Is this select's list open? Its Escape closes the list. A browser
 * without `:open` keeps the keys of an open list to itself. */
function listOpen(target: Element): boolean {
  try {
    return target.matches("select:open");
  } catch {
    return false;
  }
}

/** Is an Escape on `target` the open drawer's: on a control of the bar,
 * unless that control has something open of its own (a select's list, the
 * account's menu). */
export function isDrawerKey(target: EventTarget | null): boolean {
  if (!(target instanceof Element) || target.closest(BAR) === null) return false;
  return target.closest("details[open]") === null && !listOpen(target);
}

/** Is the focus where the closed drawer left it, not where another hook
 * put it back (Ctrl+K: the message box)? */
function focusLeft(): boolean {
  const active = document.activeElement;
  return active === null || active === document.body || active.closest(`${DRAWER}, ${BAR}`) !== null;
}

/** Closes the drawer for an Escape; once it is closed its button has the
 * focus a control had (an Escape on the page itself leaves the focus there:
 * the next one is for the layer below, the Activity panel). Call it after the hooks that give the focus back elsewhere. */
export function useDrawerEscape(drawer: boolean, setDrawer: (open: boolean) => void): () => void {
  const escaped = useRef(false);
  useEffect(() => {
    if (drawer || !escaped.current) return;
    escaped.current = false;
    if (focusLeft()) document.querySelector<HTMLElement>(BUTTON)?.focus();
  }, [drawer]);
  return useCallback(() => {
    const active = document.activeElement;
    escaped.current = active !== null && active !== document.body;
    setDrawer(false);
  }, [setDrawer]);
}
