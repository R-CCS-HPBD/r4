/**
 * The bridge wire as `project()` wants it: every line, both directions, in
 * order (packages/r4-console-core README, "project()").
 *
 * `CompanionBridgeClient` does not hand out raw lines. It routes a one-way
 * line to a channel event with the line's payload, and it answers a request
 * through a promise. The tap puts the lines back together:
 *
 * - a channel event becomes the line it was routed from (`channelLine`, the
 *   inverse of `routeBridgeLine` in `src/bridge/wire.ts`);
 * - a request made through the tap is written down as `{id, method, params}`
 *   and its outcome as `{id, ok, result | error}`, with the tap's own ids;
 * - the client's own `initialize` (it sends that one itself, at start) is
 *   written down when `init_state` reports its result;
 * - an approval answer, a question answer and a stop are written down as the
 *   line the client sends.
 *
 * Known limit: a reply reaches the tap through a promise, one microtask
 * after the client read it. Events the client read in the same chunk after
 * that reply are therefore seen before it. The session's own turns are not
 * affected (a turn's events all precede its reply, and the next turn is sent
 * only after the reply); a background agent's result that lands in the same
 * chunk right after a turn's reply is folded before the turn closes, which
 * gives the same state. An exact tap needs a `wire` event in
 * `jsonl-client.ts`, which is not a file of this lane.
 */

import type { WireEntry } from "../../../../r4-console-core/src/project/index";
import { BridgeRequestError, type ApprovalWireDecision } from "../../bridge/wire";

type Rec = Record<string, unknown>;
type Handler = (payload: unknown) => void;

/** What the tap needs of a bridge client. `CompanionBridgeClient` is one. */
export interface BridgePort {
  on(channel: string, handler: Handler): unknown;
  off(channel: string, handler: Handler): unknown;
  ensureStarted(): Promise<void>;
  request(method: string, params?: Rec, timeoutMs?: number): Promise<unknown>;
  respondApproval(id: string | number, decision: ApprovalWireDecision): void;
  respondAskUser(id: string | number, answer: string | null): void;
  cancelTurn(): void;
  shutdown(): Promise<void>;
}

/** Channel → the top-level key of the line it was routed from. */
const CHANNEL_KEYS: Readonly<Record<string, string>> = {
  event: "event",
  project_job_event: "project_job_event",
  // 2026-12-24 (audit G11, WJ-14): a watched job or run that ended.
  job_notification: "job_notification",
  team_event: "team_event",
  search_server_event: "search_server_event",
  worktree_event: "worktree_event",
  session_title: "session_title",
  session_inbox: "session_inbox",
  approval: "approval_request",
  ask_user: "ask_user_request",
  turn_stopped: "turn_stopped",
};

export const TAPPED_CHANNELS: readonly string[] = [...Object.keys(CHANNEL_KEYS), "control_event"];

function isRec(value: unknown): value is Rec {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The bridge line a channel event was routed from; undefined for a channel
 * the wire does not have. A control envelope's payload is the whole line. */
export function channelLine(channel: string, payload: unknown): Rec | undefined {
  if (channel === "control_event") return isRec(payload) ? payload : undefined;
  if (!Object.hasOwn(CHANNEL_KEYS, channel)) return undefined;
  return { [CHANNEL_KEYS[channel] as string]: payload };
}

/** The `error` object of a failed reply, as far as the rejection kept it. */
function errorOf(err: unknown): Rec {
  const message = err instanceof Error ? err.message : String(err);
  if (!(err instanceof BridgeRequestError)) return { message };
  const kept: Rec = { message, type: err.errorType, hint: err.hint, data: err.data };
  return Object.fromEntries(Object.entries(kept).filter(([, value]) => value !== undefined));
}

export class WireTap {
  private nextId = 1;
  private readonly handlers: Array<[string, Handler]> = [];

  constructor(
    private readonly bridge: BridgePort,
    private readonly sink: (entry: WireEntry) => void,
    private readonly now: () => number = Date.now,
  ) {}

  /** Start listening. Call it before the bridge starts: `init_state` is the snapshot. */
  attach(): void {
    for (const channel of TAPPED_CHANNELS) {
      this.listen(channel, (payload) => {
        const line = channelLine(channel, payload);
        if (line) this.note("out", line);
      });
    }
    this.listen("init_state", (result) => this.noteReply(this.noteRequest("initialize", {}), result));
  }

  detach(): void {
    for (const [channel, handler] of this.handlers.splice(0)) this.bridge.off(channel, handler);
  }

  /** A request through the bridge, written down with its outcome. It
   * rejects as the bridge's own `request` does. */
  async traced(method: string, params: Rec = {}, timeoutMs?: number): Promise<unknown> {
    const id = this.noteRequest(method, params);
    try {
      const result = await this.bridge.request(method, params, timeoutMs);
      this.noteReply(id, result);
      return result;
    } catch (err) {
      this.note("out", { id, ok: false, error: errorOf(err) });
      throw err;
    }
  }

  answerApproval(id: string | number, decision: ApprovalWireDecision): void {
    this.bridge.respondApproval(id, decision);
    this.note("in", { approval_response: { id, decision } });
  }

  answerQuestion(id: string | number, answer: string | null): void {
    this.bridge.respondAskUser(id, answer);
    this.note("in", { ask_user_response: { id, answer } });
  }

  /** Stop the running turn. The bridge answers with `turn_stopped`. */
  cancelTurn(): void {
    this.bridge.cancelTurn();
    this.note("in", { cancel_turn: true });
  }

  private listen(channel: string, handler: Handler): void {
    this.handlers.push([channel, handler]);
    this.bridge.on(channel, handler);
  }

  private note(dir: "in" | "out", line: Rec): void {
    this.sink({ at: this.now(), dir, line });
  }

  private noteRequest(method: string, params: Rec): string {
    const id = `s2-${this.nextId++}`;
    this.note("in", { id, method, params });
    return id;
  }

  private noteReply(id: string, result: unknown): void {
    this.note("out", { id, ok: true, result });
  }
}
