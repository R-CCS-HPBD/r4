/**
 * Who has the keys between the side column and the composer (lane L4
 * 2026-12-04, plan P2 to P5). The side column holds one region at a time:
 * a page beside the chat (`aside.ts`), else a viewer of lane UX-S6b, else
 * the Tasks list. A region is drawn while it is open; it has the keys only
 * while it is focused. Tab (or `/` on an empty filter, or a click on the
 * Thread) hands the keys to the composer and the region stays; Tab on an
 * empty composer (or a click on the column) gives them back. Esc on the
 * composer goes down the composer's own ladder first, then closes the
 * region in front.
 *
 * The Tasks list keeps its focus in `SideState.focused` (`side.ts`); the
 * viewer and the page keep theirs here, as two booleans, because their
 * controllers belong to other lanes. Under `PAGE_BELOW` a region is a page
 * over the composer: it always has the keys there.
 */

import { type Accessor, createComputed, createSignal } from "solid-js";
import { KEY } from "../keys-vocab";
import { PAGE_BELOW } from "./types";

/** What the region model reads of the Tasks list (the side controller
 * before the viewers wrap it). */
export interface RegionList {
  hasKeys(): boolean;
  isOpen(): boolean;
  blur(): void;
  focus(): boolean;
  /** Ctrl+T on the open list closes it. */
  key(chord: string): void;
}

export interface RegionDeps {
  width: Accessor<number>;
  list: RegionList;
  /** A viewer is open (`ViewerController.state() !== null`). */
  viewerOpen: Accessor<boolean>;
  /** The viewer's target: a new one opens with the keys. */
  viewerTarget: Accessor<unknown>;
  /** A page is drawn beside the chat (`aside.ts` `pageAside`). */
  pageAside: Accessor<boolean>;
  closePage(): void;
}

export interface RegionFocus {
  /** An open page has the keys: a full-width one always, one beside the chat while focused. */
  pageKeys(pageOpen: boolean): boolean;
  /** The Tasks list or the viewer has the keys. */
  sideKeys(): boolean;
  /** The viewer is drawn (open, and the list does not have the keys over it). */
  viewerDrawn(): boolean;
  /** Tab in a region, `/`, a click on the Thread: true when one gave the keys up. */
  blur(): boolean;
  /** Tab on an empty composer, a click on the column: true when one took the keys. */
  focus(): boolean;
  /** Esc that the composer did not use: a region without the keys in front closes. */
  escape(): boolean;
  /** The footer key of a region drawn without the keys (`tab pane`, `tab tasks`). */
  hint(): string | undefined;
  /** A page was opened by the user: it has the keys, the column's region gives them up. */
  pageOpened(): void;
}

export function createRegionFocus(deps: RegionDeps): RegionFocus {
  const [pageBlurred, setPageBlurred] = createSignal(false);
  const [viewerBlurred, setViewerBlurred] = createSignal(false);
  // A viewer that opens (a new target) has the keys.
  createComputed(() => {
    deps.viewerTarget();
    setViewerBlurred(false);
  });
  const wide = (): boolean => deps.width() >= PAGE_BELOW;
  const viewerDrawn = (): boolean => deps.viewerOpen() && !deps.list.hasKeys();
  const viewerKeys = (): boolean => viewerDrawn() && !(viewerBlurred() && wide());
  const listWaiting = (): boolean => deps.list.isOpen() && !deps.list.hasKeys();

  const blurColumn = (): boolean => {
    if (deps.list.hasKeys()) {
      deps.list.blur();
      return true;
    }
    if (!viewerKeys() || !wide()) return false;
    setViewerBlurred(true);
    return true;
  };

  const focusColumn = (): boolean => {
    if (viewerDrawn() && viewerBlurred()) {
      setViewerBlurred(false);
      return true;
    }
    return listWaiting() && deps.list.focus();
  };

  return {
    pageKeys: (pageOpen) => pageOpen && !(deps.pageAside() && pageBlurred()),
    sideKeys: () => !deps.pageAside() && (deps.list.hasKeys() || viewerKeys()),
    viewerDrawn,
    blur: () => {
      if (!deps.pageAside()) return blurColumn();
      if (pageBlurred()) return false;
      setPageBlurred(true);
      return true;
    },
    focus: () => {
      if (!deps.pageAside()) return focusColumn();
      if (!pageBlurred()) return false;
      setPageBlurred(false);
      return true;
    },
    escape: () => {
      if (deps.pageAside() && pageBlurred()) {
        deps.closePage();
        return true;
      }
      if (deps.viewerOpen() || !listWaiting()) return false;
      deps.list.key("ctrl+t");
      return true;
    },
    hint: () => {
      if (deps.pageAside()) return pageBlurred() ? KEY.tabPane : undefined;
      if (viewerDrawn() && viewerBlurred() && wide()) return KEY.tabPane;
      return listWaiting() ? KEY.tabTasks : undefined;
    },
    pageOpened: () => {
      setPageBlurred(false);
      if (deps.width() < PAGE_BELOW) return;
      if (deps.list.hasKeys()) deps.list.blur();
      if (deps.viewerOpen()) setViewerBlurred(true);
    },
  };
}
