/**
 * The rail: shell2's bridge as the frozen classic code sees it (plan
 * 2026-12-04, gap S1, interface I1).
 *
 * The frozen `commands/slash.ts`, the classic list overlays and the
 * classic stores call `getCompanionBridge()`; the provider of `classic.ts`
 * answers with this rail. It is the raw bridge client with one change:
 * `request` goes through the session runtime (`runtime.request`), so every
 * reply passes the WireTap and the projection sees it. A `/clear` that
 * answers `cleared: true` then empties the Thread on screen, and a reply
 * that carries the session snapshot patches the footer.
 *
 * Every other member (`on`, `off`, `reconnect`, `ensureStarted`,
 * `respondAskUser`, `respondApproval`, `cancelTurn`, `shutdown`, …) is the
 * raw client's own, bound to it: a member the rail does not name is still
 * there (a Proxy, not a copy).
 *
 * One guard: the projection reads a `dispatch_slash_command` request as a
 * turn request and its reply as the end of the turn. While a turn runs, a
 * slash command's reply would close the running turn on screen, so a slash
 * command sent mid-turn goes on the raw client (as before the rail).
 */

import type { ClassicRail } from "./classic";

type Rec = Record<string, unknown>;

/** What the rail reads of the session runtime. */
export interface RailRuntime {
  request(method: string, params?: Rec, timeoutMs?: number): Promise<unknown>;
  sessionId(): string;
  busy(): boolean;
  project(): string;
}

/** The rail: the raw client's members, `request` through the runtime, and
 * what the classic mirror reads (`mirror.ts`). */
export type Rail = ClassicRail & {
  sessionId(): string;
  busy(): boolean;
  project(): string;
};

/** The method the projection reads as a turn (`request:dispatch_slash_command`). */
export const SLASH_METHOD = "dispatch_slash_command";

/** The rail's own members; every other member is the raw client's. */
function railMembers(raw: ClassicRail, rt: RailRuntime): Rec {
  const request = (method: string, params?: Rec, timeoutMs?: number): Promise<unknown> => {
    if (method === SLASH_METHOD && rt.busy()) return raw.request(method, params, timeoutMs);
    return rt.request(method, params ?? {}, timeoutMs);
  };
  return { request, sessionId: () => rt.sessionId(), busy: () => rt.busy(), project: () => rt.project() };
}

/** The raw client with `request` through the runtime (interface I1). */
export function railThrough(raw: ClassicRail, rt: RailRuntime): Rail {
  const own = railMembers(raw, rt);
  return new Proxy(raw as object, {
    get(target, prop, _receiver) {
      if (typeof prop === "string" && Object.hasOwn(own, prop)) return own[prop];
      const value: unknown = Reflect.get(target, prop, target);
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
    has(target, prop) {
      return (typeof prop === "string" && Object.hasOwn(own, prop)) || Reflect.has(target, prop);
    },
  }) as Rail;
}

/** True when `value` is a rail (the mirror reads the session through it). */
export function isRail(value: unknown): value is Rail {
  if (typeof value !== "object" || value === null) return false;
  const rail = value as Partial<Rail>;
  return typeof rail.sessionId === "function" && typeof rail.busy === "function" && typeof rail.project === "function";
}

/** The reload of the session on screen after a project switch. */
export const RELOAD_TIMEOUT_MS = 30_000;

function failureOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).split("\n")[0] ?? "";
}

/** What the user reads when the switch worked and the reload did not. */
export function reloadFailedText(why: string): string {
  return `the project switched, but this session did not reload: ${why}. Tasks stay paused; reopen the session from Sessions (^K)`;
}

/**
 * The rail the frozen code calls, with the reload a project switch needs
 * (audit compute C-1, 2026-12-24). The frozen `/project switch <id>` sends
 * `project_switch`, then `get_state`. Neither answer is a session snapshot,
 * and the runtime keeps the task poll closed from a `project_switch` until
 * a snapshot names the new project (`state/runtime.ts` `refreshingProject`):
 * typed, the switch stalled the poll and the header kept the old project.
 * The Projects page reloads the session itself; the frozen code cannot, so
 * its `project_switch` is followed here by the `load_session` of the
 * session on screen. The switch's own answer is not held back by it; a
 * reload that fails is said through `notice`.
 */
export function withProjectReload(rail: Rail, notice: (text: string) => void): Rail {
  const reload = (): void => {
    const sid = rail.sessionId();
    if (sid === "") return;
    rail.request("load_session", { session_id: sid }, RELOAD_TIMEOUT_MS).catch((error: unknown) => notice(reloadFailedText(failureOf(error))));
  };
  const request = async (method: string, params?: Rec, timeoutMs?: number): Promise<unknown> => {
    const result = await rail.request(method, params, timeoutMs);
    if (method === "project_switch") reload();
    return result;
  };
  return new Proxy(rail as object, {
    get(target, prop) {
      return prop === "request" ? request : (Reflect.get(target, prop, target) as unknown);
    },
  }) as Rail;
}
