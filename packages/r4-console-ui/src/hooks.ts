/**
 * React glue over a ConsoleStore (design commit; no worker task). The
 * mount (`packages/r4-app`, the VS Code webview) creates one store per
 * transport and reads it here.
 */

import { useEffect, useSyncExternalStore } from "react";

import type { ConsoleState, ConsoleStore } from "./types";

/** The store's state; follows `sid` while mounted (when given). */
export function useConsoleState(store: ConsoleStore, sid?: string): ConsoleState {
  useEffect(() => {
    if (sid === undefined) return undefined;
    store.open(sid);
    return () => store.close(sid);
  }, [store, sid]);
  return useSyncExternalStore(store.subscribe, store.getState, store.getState);
}
