/** Shared builders for the projection tests: the recordings of lane UX-F1
 * replayed through `project()` and the reducer. */

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { type Projection, type WireEntry, createProjection, project } from "../../src/project";
import { type SessionView, type ViewOp, type ViewState, applyOps, emptyViewState, sessionView } from "../../src/view";

export const REPO = resolve(import.meta.dir, "..", "..", "..", "..");
export const RECORDINGS = join(REPO, "packages", "r4-tui-v3", "tests", "pty-live", "fixture-bridge", "recordings");
export const RECORDING_NAMES = ["fx-rich", "fx-fail", "fx-quota", "fx-work"] as const;

/** The recorder's frozen clock (recordings/record.ts FROZEN_AT). */
export const T0 = Date.parse("2026-11-24T00:00:00.000Z");
/** The session id every recording uses. */
export const SID = "fx-frozen";

type Line = Record<string, unknown>;

/** A recording as wire entries: `t` is scripted time since the bridge started. */
export function recording(name: string): WireEntry[] {
  return readFileSync(join(RECORDINGS, `${name}.jsonl`), "utf8")
    .split("\n")
    .filter((raw) => raw.trim())
    .map((raw) => JSON.parse(raw) as { t: number; dir: "in" | "out"; line: Line })
    .map((row) => ({ at: T0 + row.t, dir: row.dir, line: row.line }));
}

export interface Replay {
  projection: Projection;
  ops: ViewOp[];
  state: ViewState;
  view: SessionView;
}

/** Fold wire entries through `project()` and the reducer. */
export function replay(entries: WireEntry[], projection: Projection = createProjection()): Replay {
  const ops = entries.flatMap((entry) => project(projection, entry));
  const state = applyOps(emptyViewState(), ops);
  return { projection, ops, state, view: sessionView(state, projection.sid ?? SID) as SessionView };
}

// ── A hand-written wire, for the cases no recording holds ──────────────────

/** Builds wire entries with a clock that moves 10 ms per line. */
export function wire() {
  let at = T0;
  let id = 0;
  const entries: WireEntry[] = [];
  const push = (dir: "in" | "out", line: Line): void => {
    at += 10;
    entries.push({ at, dir, line });
  };
  const api = {
    entries,
    out: (line: Line) => push("out", line),
    in: (line: Line) => push("in", line),
    event: (type: string, message = "", data: Line = {}) => push("out", { event: { type, message, data } }),
    envelope: (type: string, payload: Line) => push("out", { type, payload: { version: 1, session_id: SID, ...payload } }),
    /** A request and the id its reply must carry. */
    request: (method: string, params: Line = {}): number => {
      id += 1;
      push("in", { id, method, params });
      return id;
    },
    ok: (requestId: number, result: Line = {}) => push("out", { id: requestId, ok: true, result }),
    fail: (requestId: number, error: Line) => push("out", { id: requestId, ok: false, error }),
    /** `initialize` answered for the fixture session. */
    init: (session: Line = {}, result: Line = {}): void => {
      const requestId = api.request("initialize");
      const state = { id: SID, name: "fixture session", model: "fixture-model", interaction_mode: "chat", venue: "local", ...session };
      api.ok(requestId, { session: state, config: { project_id: "example" }, messages: [], ...result });
    },
    /** `send_message` sent and its turn opened; the request id. */
    turn: (userText: string, turnId = "t1"): number => {
      const requestId = api.request("send_message", { text: userText });
      api.event("turn_opened", "", { turn_id: turnId });
      return requestId;
    },
  };
  return api;
}

export function blocksOf(view: SessionView, turnId: string) {
  return view.turns.byId[turnId]?.blocks ?? [];
}
