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
 *
 * 2026-12-24 (next-shell parity):
 * - The classic chat entry is also what the mounted overlays call (the
 *   palette, a picker's Enter, the connect wizard). Its sink sends those
 *   lines to shell2's port (audit A33); the backend below calls the
 *   ORIGINAL entry, captured before the sinks went in.
 * - The mirror also asks the bridge for its state (`mirror.ts`), so the
 *   dispatch waits for that read (2 s at most).
 * - The frozen code's `project_switch` is followed by the session's reload
 *   (`rail.ts` `withProjectReload`, compute C-1).
 * - The classic team and loop polls are quiet (`sinks.ts` `quietPollers`).
 */

import type { SlashBackend } from "../composer/slash-adapter";
import { loadFrozenSlash } from "../composer/slash-adapter";
import type { SlashOutcome } from "../composer/types";
import { type StateField, mirrorSession, mirrorState } from "./mirror";
import { bindJobResults } from "./project-jobs";
import { isRail, withProjectReload } from "./rail";
import { type ActionsLike, type SinkExtras, type SinkHost, classicSinks, installQuiet, installSinks } from "./sinks";
import { type GateStore, bindGateStore, releaseHeld } from "./submit-gate";
import { TOUR_FOLLOW } from "./tour-follow";
import { OFFLINE_NEEDS } from "../state/status-words";

/** A bridge as the frozen code uses it (`CompanionBridgeClient`'s calls). */
export interface ClassicRail {
  request(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<unknown>;
}

/** The same words a page's read fails with (`state/status-words.ts`). */
export const OFFLINE_REFUSAL = OFFLINE_NEEDS;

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
  /** A mounted overlay holds Esc for a step of its own (the remote source
   * picker's pending push confirm): the key is the overlay's, not the
   * modal sweep's (audit slash.md E, 2026-12-24). Absent: never. */
  ownsEscape?(): boolean;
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
  // Absent on a host (a test's stand-in): the classic entry runs the line.
  get dispatch() {
    const host = current?.sinks;
    return host?.dispatch ? (line: string) => host.dispatch?.(line) : undefined;
  },
  openAsk: () => current?.sinks.openAsk?.(),
  openSession: (id) => current?.sinks.openSession?.(id),
  sideQuestion: (question) => current?.sinks.sideQuestion?.(question),
};

type Stores = typeof import("../../stores");

/** The sinks' extras: the classic list overlay and chat entry (captured
 * before the sinks go in), and the web-access answer's
 * message. */
function sinkExtras(actions: Record<string, unknown>): SinkExtras {
  return {
    tour: TOUR_FOLLOW,
    openListOverlay: actions.openListOverlay as SinkExtras["openListOverlay"],
    dispatchSlash: actions.dispatchSlashFromChat as SinkExtras["dispatchSlash"],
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

/** One mirrored field into the classic store, through the setter the
 * classic snapshot mapping uses for it. */
function writeState(stores: Stores, field: StateField, value: unknown): void {
  if (field === "identityUsername") stores.actions.setIdentityState({ username: String(value ?? "") });
  else if (field === "connection") stores.actions.setConnection(value as Parameters<Stores["actions"]["setConnection"]>[0]);
  else stores.setScopedField(field, value);
}

/** Gap S11: the frozen code reads the classic active tab; write shell2's
 * session into it first (`mirror.ts`), then what the bridge says of the
 * session (venue, mode, account; 2026-12-24). A bridge that is not a rail
 * (offline, a stand-in) is not asked. */
async function mirrorInto(stores: Stores, line: string): Promise<void> {
  const bridge = current?.bridge();
  if (!mirrorSession(bridge, (field, value) => stores.setScopedField(field, value)) || !isRail(bridge)) return;
  await mirrorState(bridge, line, (field, value) => writeState(stores, field, value));
}

/** The bridge the frozen code calls: shell2's rail, with the reload a
 * project switch needs (`rail.ts`); one wrapper per rail, so the classic
 * code's own per-bridge bookkeeping holds. Not a rail: as it is. */
const reloading = new WeakMap<object, ClassicRail>();
function frozenBridge(): ClassicRail {
  const bridge = current?.bridge() ?? null;
  if (!isRail(bridge)) return bridge ?? OFFLINE_RAIL;
  const made = reloading.get(bridge) ?? withProjectReload(bridge, (text) => currentSinks.output.add(text));
  reloading.set(bridge, made);
  return made;
}

/** Teams D9: the classic loop and team polls answer without a request;
 * a loop's detail goes on while its notice is on the page on screen. */
async function quietClassicPollers(): Promise<() => void> {
  const [loops, teams] = await Promise.all([import("../../stores/loops"), import("../../stores/teams")]);
  const actions = { loops: loops.loopsActions as unknown as ActionsLike, teams: teams.teamsActions as unknown as ActionsLike };
  return installQuiet(actions, (key) => current?.sinks.output.showing(key) ?? false);
}

async function load(): Promise<Classic> {
  const bridge = await import("../../bridge/jsonl-client");
  type Client = ReturnType<typeof bridge.getCompanionBridge>;
  const stores = await import("../../stores");
  const actions = stores.actions as unknown as Record<string, unknown>;
  // The classic chat entry, before its sink: the port runs a line with it.
  const chatEntry = stores.actions.dispatchSlashFromChat;
  const restore = installSinks(actions, classicSinks(currentSinks, sinkExtras(actions)));
  // persona-15: where the classic tour is, for what shell2 says of it.
  // 2027-01-01: counted when it is said: the first-run tour and the
  // product tour have different lengths.
  const tour = await import("../../lib/tour-steps");
  TOUR_FOLLOW.bind(() => ({ index: stores.workspace.tourStep, total: tour.tourStepCount() }));
  const unquiet = await quietClassicPollers();
  const frozen = await loadFrozenSlash();
  const claims = await import("../../keymap/key-claims");
  const readiness = await import("../../lib/readiness-sync");
  // A17: a project job's report is printed (`project-jobs.ts`); bound on
  // the client under the rail, which outlives a wrapper.
  const printJobs = (): void =>
    bindJobResults(current?.bridge(), readiness.parseReadinessResult, (text) => current?.sinks.output.add(text), (raw) => current?.sinks.jobShown?.(raw) ?? false);
  // After the imports: the classic store registers its tab provider when
  // it loads (a tab runtime would start a second bridge); this one wins.
  bridge.registerCompanionBridgeProvider(() => frozenBridge() as unknown as Client);
  bindGateStore(gateStore(stores));
  return {
    backend: {
      ...frozen,
      dispatch: async (line) => {
        await mirrorInto(stores, line);
        printJobs();
        return (await chatEntry(line)) as SlashOutcome;
      },
    },
    closeOverlays: () => stores.actions.closeModalOverlays(),
    openPalette: () => {
      // The palette's rows run through the port, which mirrors again.
      void mirrorInto(stores, "");
      stores.actions.openCommandPalette();
    },
    // A claim with no handler of its own yields the key to the overlay's
    // focused input (`keymap/key-claims.ts`); shell2 installs no classic
    // keymap, so only a mounted overlay's claim can hold here.
    ownsEscape: () => {
      const top = claims.topClaimant("escape");
      return top !== undefined && top.onKey === undefined;
    },
    release: () => {
      restore();
      unquiet();
      TOUR_FOLLOW.bind(null);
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
