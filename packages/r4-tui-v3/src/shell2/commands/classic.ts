/**
 * The classic command machinery, loaded on first use (lane UX-S6c).
 *
 * `commands/slash.ts`, the classic palette and the setup overlays import
 * the classic store; shell2 loads them only when a command, Ctrl+P or the
 * catalog asks. Loading does three things, once:
 *
 * 1. The bridge provider: `getCompanionBridge()` (every bridge call of the
 *    frozen code) answers with shell2's own bridge, never a second one.
 *    With no bridge (offline) it answers with a rail that refuses.
 * 2. The sinks (`sinks.ts`) on the classic `actions`.
 * 3. The frozen backend for the composer's adapter, whose dispatch is the
 *    classic chat entry `actions.dispatchSlashFromChat` (pickers, then the
 *    dispatcher), called unchanged.
 */

import type { SlashBackend } from "../composer/slash-adapter";
import { loadFrozenSlash } from "../composer/slash-adapter";
import type { SlashOutcome } from "../composer/types";
import { type SinkHost, classicSinks, installSinks } from "./sinks";

/** A bridge as the frozen code uses it (`CompanionBridgeClient`'s calls). */
export interface ClassicRail {
  request(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<unknown>;
}

export const OFFLINE_REFUSAL = "offline: there is no bridge for this command";

/** The rail of an offline console: every call is refused by name. */
export const OFFLINE_RAIL = {
  request: () => Promise.reject(new Error(OFFLINE_REFUSAL)),
  respondAskUser: () => undefined,
  respondApproval: () => undefined,
  cancelTurn: () => undefined,
  on: () => undefined,
  off: () => undefined,
  ensureStarted: () => Promise.reject(new Error(OFFLINE_REFUSAL)),
};

export interface ClassicHost {
  /** shell2's bridge client; null offline. */
  bridge(): ClassicRail | null;
  sinks: SinkHost;
}

/** What shell2 uses of the classic machinery once it is loaded. */
export interface Classic {
  backend: SlashBackend;
  /** Esc on a setup overlay: the classic modal sweep (never the turn). */
  closeOverlays(): void;
  openPalette(): void;
  /** Undo the sinks and the provider (tests). */
  release(): void;
}

let loaded: Promise<Classic> | null = null;
/** The console the classic machinery serves: the last one that loaded it.
 * The store is one per process, so the provider and the sinks read the
 * host through this reference (a second console in one process, as in the
 * tests, takes them over). */
let current: ClassicHost | null = null;

/** The sinks' host, read through `current` at each call. */
const currentSinks: SinkHost = {
  get output() {
    return (current as ClassicHost).sinks.output;
  },
  route: (route) => current?.sinks.route(route),
  toast: (text) => current?.sinks.toast(text),
  submit: (text) => current?.sinks.submit(text),
  setDraft: (text) => current?.sinks.setDraft(text),
};

async function load(): Promise<Classic> {
  const bridge = await import("../../bridge/jsonl-client");
  type Client = ReturnType<typeof bridge.getCompanionBridge>;
  const stores = await import("../../stores");
  const actions = stores.actions as unknown as Record<string, unknown>;
  const restore = installSinks(actions, classicSinks(currentSinks));
  const frozen = await loadFrozenSlash();
  // After the imports: the classic store registers its tab provider when
  // it loads (a tab runtime would start a second bridge); this one wins.
  bridge.registerCompanionBridgeProvider(() => (current?.bridge() ?? OFFLINE_RAIL) as unknown as Client);
  return {
    backend: { ...frozen, dispatch: (line) => stores.actions.dispatchSlashFromChat(line) as Promise<SlashOutcome> },
    closeOverlays: () => stores.actions.closeModalOverlays(),
    openPalette: () => stores.actions.openCommandPalette(),
    release: () => {
      restore();
      bridge.registerCompanionBridgeProvider(null);
      loaded = null;
      current = null;
    },
  };
}

/** The classic machinery, loaded once per process (the store is one); it
 * serves the host that asked last. */
export function loadClassic(host: ClassicHost): Promise<Classic> {
  current = host;
  loaded ??= load();
  return loaded;
}
