/**
 * The classic command machinery, loaded on first use (lane UX-S6c).
 *
 * `commands/slash.ts`, the classic palette and the setup overlays import
 * the classic store; shell2 loads them only when a command, Ctrl+P or the
 * catalog asks. Loading does four things, once:
 *
 * 1. The bridge provider: `getCompanionBridge()` (every bridge call of the
 *    frozen code) answers with shell2's own bridge, never a second one.
 *    With no bridge (offline) it answers with a rail that refuses. The
 *    console passes the rail of `rail.ts` (plan 2026-12-04, gap S1): its
 *    `request` goes through the session runtime, so the projection sees
 *    every reply (`/clear` empties the Thread).
 * 2. The sinks (`sinks.ts`) on the classic `actions`, with the ORIGINAL
 *    `openListOverlay` captured first (the connect menu, `/source`, …).
 * 3. The frozen backend for the composer's adapter, whose dispatch is the
 *    classic chat entry `actions.dispatchSlashFromChat` (pickers, then the
 *    dispatcher), called unchanged. Before each dispatch, and before the
 *    palette opens, shell2's session is mirrored into the classic active
 *    tab (`mirror.ts`, gaps S11 and G5).
 * 4. The submit gate's view of the store (`submit-gate.ts`, gaps T1, C6).
 */

import type { SlashBackend } from "../composer/slash-adapter";
import { loadFrozenSlash } from "../composer/slash-adapter";
import type { SlashOutcome } from "../composer/types";
import { mirrorSession } from "./mirror";
import { type SinkExtras, type SinkHost, classicSinks, installSinks } from "./sinks";
import { type GateStore, bindGateStore, releaseHeld } from "./submit-gate";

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
  relay: (text) => {
    const sinks = current?.sinks;
    if (sinks?.relay) sinks.relay(text);
    else sinks?.submit(text);
  },
  setDraft: (text) => current?.sinks.setDraft(text),
};

type Stores = typeof import("../../stores");

/** The sinks' extras: the classic list overlay (captured before the sinks
 * go in), the rail for `/btw`, and the web-access answer's message. */
function sinkExtras(actions: Record<string, unknown>): SinkExtras {
  return {
    openListOverlay: actions.openListOverlay as SinkExtras["openListOverlay"],
    bridge: () => current?.bridge() ?? null,
    sendMessage: (text) => {
      if (!releaseHeld(text)) currentSinks.submit(text);
    },
  };
}

/** The classic store as the submit gate reads it (`submit-gate.ts`). */
function gateStore(stores: Stores): GateStore {
  return {
    workspace: stores.workspace as unknown as GateStore["workspace"],
    actions: stores.actions as unknown as GateStore["actions"],
    teams: async () => (await import("../../stores/teams")).teamsActions as unknown as Awaited<ReturnType<GateStore["teams"]>>,
  };
}

/** Gap S11: the frozen code reads the classic active tab; write shell2's
 * session into it first (`mirror.ts`). */
function mirrorInto(stores: Stores): void {
  mirrorSession(current?.bridge(), (field, value) => stores.setScopedField(field, value));
}

async function load(): Promise<Classic> {
  const bridge = await import("../../bridge/jsonl-client");
  type Client = ReturnType<typeof bridge.getCompanionBridge>;
  const stores = await import("../../stores");
  const actions = stores.actions as unknown as Record<string, unknown>;
  const restore = installSinks(actions, classicSinks(currentSinks, sinkExtras(actions)));
  const frozen = await loadFrozenSlash();
  // After the imports: the classic store registers its tab provider when
  // it loads (a tab runtime would start a second bridge); this one wins.
  bridge.registerCompanionBridgeProvider(() => (current?.bridge() ?? OFFLINE_RAIL) as unknown as Client);
  bindGateStore(gateStore(stores));
  return {
    backend: {
      ...frozen,
      dispatch: (line) => {
        mirrorInto(stores);
        return stores.actions.dispatchSlashFromChat(line) as Promise<SlashOutcome>;
      },
    },
    closeOverlays: () => stores.actions.closeModalOverlays(),
    openPalette: () => {
      mirrorInto(stores);
      stores.actions.openCommandPalette();
    },
    release: () => {
      restore();
      bindGateStore(null);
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
