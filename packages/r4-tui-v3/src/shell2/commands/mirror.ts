/**
 * The classic mirror (plan 2026-12-04, gaps S11 and G5; widened 2026-12-24,
 * audit rows A7, A8, A21, A23, compute C-2 and C-4).
 *
 * The frozen `commands/slash.ts` reads the session it acts on from the
 * classic store's active tab: `/fork` and `/session view|pin|rename|fork`
 * read `activeTab().sessionId`, `/save` refuses while
 * `activeTab().chatStreaming` is set, project commands fall back to
 * `activeTab().identityProjectId`. shell2 never fills that store, so those
 * commands said "no active session" or ran mid-turn.
 *
 * Before each frozen dispatch (and before the palette opens), `classic.ts`
 * writes shell2's session id, busy flag and project into the classic active
 * tab through the store's own scoped setter. One way only: shell2 never
 * reads them back.
 *
 * 2026-12-24: three fields were not enough. The frozen commands also read
 * the venue (`/venue pause|resume|status`, `/web`, `/sandbox on|off`), the
 * mode and its trust source (`/settings matrix`), the signed-in account
 * (`/circles enter`), the tab's project (`/project run`, `/project delete`)
 * and the gateway's connection (`/project create`'s register hint). The
 * mirror now asks the bridge for its state (`get_state`, a local read)
 * before a dispatch and writes what the classic snapshot mapping writes
 * (`bridge/map-state.ts`), field by field; the gateway's readiness is asked
 * only by the commands that read it (`READINESS_COMMANDS`). A read that
 * fails or is late leaves the fields as the last dispatch wrote them.
 */

import { mapSandbox } from "../../lib/sandbox";
import { mapSnapshotVenueRuntime } from "../../lib/venue-runtime";
import { mapWebAccess } from "../../lib/web-access";
import { isRail } from "./rail";

type Rec = Record<string, unknown>;

/** What the mirror reads: the rail (`rail.ts`), or any source of the three. */
export interface MirrorSource {
  sessionId(): string;
  busy(): boolean;
  project(): string;
}

/** The classic active-tab fields the mirror writes from the rail. */
export type MirrorField = "sessionId" | "chatStreaming" | "identityProjectId";

/** The classic fields the mirror writes from the bridge's state. All are
 * fields of the active tab but `identityUsername` and `connection`, which
 * are the workspace's (`classic.ts` writes each through its own setter). */
export type StateField =
  | "sessionVenue"
  | "venueRuntime"
  | "webAccess"
  | "sandbox"
  | "interactionMode"
  | "permissionMode"
  | "trustSource"
  | "identityProfile"
  | "identitySource"
  | "identityCredential"
  | "identityUsername"
  | "project"
  | "connection";

/** The classic scoped setter (`stores/index.ts` `setScopedField`). */
export type MirrorWrite = (field: MirrorField, value: string | boolean) => void;
export type StateWrite = (field: StateField, value: unknown) => void;

/** The values the mirror writes for `source`. */
export function mirrorValues(source: MirrorSource): ReadonlyArray<readonly [MirrorField, string | boolean]> {
  return [
    ["sessionId", source.sessionId()],
    ["chatStreaming", source.busy()],
    ["identityProjectId", source.project()],
  ];
}

/** Write `source` into the classic active tab. A bridge that is not a rail
 * (offline, a test's stand-in) writes nothing. */
export function mirrorSession(source: unknown, write: MirrorWrite): boolean {
  if (!isRail(source)) return false;
  for (const [field, value] of mirrorValues(source)) write(field, value);
  return true;
}

function isRec(value: unknown): value is Rec {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

type Pair = readonly [StateField, unknown];

/** One pair per string the block carries: a block without the key leaves
 * the classic field alone. */
function strings(block: Rec, keys: ReadonlyArray<readonly [string, StateField]>): Pair[] {
  return keys.flatMap(([key, field]): Pair[] => (typeof block[key] === "string" ? [[field, block[key]]] : []));
}

const SESSION_STRINGS: ReadonlyArray<readonly [string, StateField]> = [
  ["interaction_mode", "interactionMode"],
  ["permission_mode", "permissionMode"],
  // An empty trust source clears the badge (ADR-104), so "" is written too.
  ["trust_source", "trustSource"],
];

/** The session block: venue, remote runtime, web access, sandbox, mode. */
function sessionPairs(session: Rec): Pair[] {
  const pairs: Pair[] = strings(session, SESSION_STRINGS);
  const venue = str(session.venue);
  if (venue !== undefined) pairs.push(["sessionVenue", venue || "local"]);
  if (Object.hasOwn(session, "venue_runtime")) pairs.push(["venueRuntime", mapSnapshotVenueRuntime(session.venue_runtime)]);
  if (Object.hasOwn(session, "web_access")) pairs.push(["webAccess", mapWebAccess(session.web_access)]);
  if (Object.hasOwn(session, "sandbox")) pairs.push(["sandbox", mapSandbox(session.sandbox)]);
  return pairs;
}

const CONFIG_STRINGS: ReadonlyArray<readonly [string, StateField]> = [
  ["profile", "identityProfile"],
  ["source_name", "identitySource"],
  ["credential", "identityCredential"],
];

/** The classic `ResearchProject` of a project id (`types.ts`): the frozen
 * commands read its id only. No id: no project. */
function projectOf(id: string): unknown {
  return id === "" ? null : { id, name: id, description: "", status: "active", goalIds: [] };
}

/** The config block: who is signed in, with what, on which project. A
 * config that names no account is a signed-out one: the name is cleared,
 * or `/circles enter` would act for the account that left. */
function configPairs(config: Rec): Pair[] {
  const pairs: Pair[] = strings(config, CONFIG_STRINGS);
  pairs.push(["identityUsername", str(config.username) ?? ""]);
  const project = str(config.project_id);
  if (project !== undefined) pairs.push(["project", projectOf(project)]);
  return pairs;
}

/** What a state snapshot (`get_state`, or the `state` of `get_status`) says
 * the classic store must hold. Anything that is not a snapshot: nothing. */
export function stateValues(state: unknown): Pair[] {
  if (!isRec(state)) return [];
  const session = isRec(state.session) ? sessionPairs(state.session) : [];
  const config = isRec(state.config) ? configPairs(state.config) : [];
  return [...session, ...config];
}

/** The classic connection row of a readiness reply (`get_status`): the
 * gateway answered, so it is reached; its own word says whether it is ready. */
export function connectionValues(status: unknown): Pair[] {
  if (!isRec(status) || !isRec(status.readiness)) return [];
  return [["connection", { gateway: status.readiness.ready === true ? "connected" : "disconnected" }]];
}

/** Commands whose frozen code reads `workspace.connection` (compute C-4:
 * `/project create` offers `/project register` only on a reached gateway).
 * Only they pay for the gateway read. */
const READINESS_COMMANDS = /^\/projects?\s+(?:create|register)\b/iu;

export function needsReadiness(line: string): boolean {
  return READINESS_COMMANDS.test(line.trim());
}

/** The bridge as the mirror asks it. */
export interface MirrorBridge {
  request(method: string, params?: Rec, timeoutMs?: number): Promise<unknown>;
}

/** `get_state` is answered by the bridge process itself; a bridge that does
 * not answer in this time is not waited for (the command still runs). */
export const STATE_TIMEOUT_MS = 2_000;
/** `get_status` asks the gateway too. */
export const READINESS_TIMEOUT_MS = 5_000;

async function ask(bridge: MirrorBridge, method: string, timeoutMs: number): Promise<unknown> {
  try {
    return await bridge.request(method, {}, timeoutMs);
  } catch {
    // A read that failed mirrors nothing; the command says what is wrong.
    return undefined;
  }
}

/** Ask the bridge and write its state into the classic store, before the
 * frozen code runs `line`. Resolves to the number of fields written. */
export async function mirrorState(bridge: MirrorBridge, line: string, write: StateWrite): Promise<number> {
  const pairs = needsReadiness(line)
    ? await ask(bridge, "get_status", READINESS_TIMEOUT_MS).then((status) => [...stateValues(isRec(status) ? status.state : undefined), ...connectionValues(status)])
    : stateValues(await ask(bridge, "get_state", STATE_TIMEOUT_MS));
  for (const [field, value] of pairs) write(field, value);
  return pairs.length;
}
