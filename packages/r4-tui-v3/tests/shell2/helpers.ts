/**
 * Test doubles for shell2 (lane UX-S1): a bridge client that never starts a
 * process, and a player that feeds it a recording of lane UX-F1
 * (tests/pty-live/fixture-bridge/recordings) the way the real client would
 * see it: one-way lines as channel events, replies through the promise of
 * the request they answer.
 */

import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { WireEntry } from "../../../r4-console-core/src/project/index";
import { type ApprovalWireDecision, bridgeReplyError, routeBridgeLine } from "../../src/bridge/wire";
import type { SessionRuntime } from "../../src/shell2/state/runtime";
import type { BridgePort } from "../../src/shell2/state/wire-tap";

export type Rec = Record<string, unknown>;

const RECORDINGS = join(import.meta.dir, "..", "pty-live", "fixture-bridge", "recordings");
/** The recorder's frozen clock (recordings/record.ts). */
export const T0 = Date.parse("2026-11-24T00:00:00.000Z");

export function recording(name: string): WireEntry[] {
  return readFileSync(join(RECORDINGS, `${name}.jsonl`), "utf8")
    .split("\n")
    .filter((raw) => raw.trim())
    .map((raw) => JSON.parse(raw) as { t: number; dir: "in" | "out"; line: Rec })
    .map((row) => ({ at: T0 + row.t, dir: row.dir, line: row.line }));
}

export interface PendingRequest {
  method: string;
  params: Rec;
  resolve(value: unknown): void;
  reject(err: Error): void;
}

export class FakeBridge extends EventEmitter implements BridgePort {
  readonly requests: PendingRequest[] = [];
  /** The out-of-band lines the console wrote. */
  readonly sent: Rec[] = [];
  starts = 0;
  shutdowns = 0;
  /** Set to make the next start fail. */
  startError: Error | null = null;
  /** What `initialize` answers when the bridge starts; null: nothing. */
  initResult: Rec | null = null;

  async ensureStarted(): Promise<void> {
    this.starts += 1;
    if (this.startError) throw this.startError;
    if (this.initResult) this.emit("init_state", this.initResult);
  }

  request(method: string, params: Rec = {}): Promise<unknown> {
    return new Promise((resolve, reject) => {
      this.requests.push({ method, params, resolve, reject });
    });
  }

  respondApproval(id: string | number, decision: ApprovalWireDecision): void {
    this.sent.push({ approval_response: { id, decision } });
  }

  respondAskUser(id: string | number, answer: string | null): void {
    this.sent.push({ ask_user_response: { id, answer } });
  }

  cancelTurn(): void {
    this.sent.push({ cancel_turn: true });
  }

  async shutdown(): Promise<void> {
    this.shutdowns += 1;
  }

  /** One line from the bridge, routed as `CompanionBridgeClient` routes it. */
  deliver(line: Rec): void {
    const routed = routeBridgeLine(line);
    if (routed.kind === "notification") this.emit(routed.channel, routed.payload);
  }

  last(): PendingRequest {
    return this.requests[this.requests.length - 1] as PendingRequest;
  }
}

/** Let promise continuations run (a reply reaches the tap one microtask later). */
export function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** `initialize` of the fixture session, as the fixture bridge answers it. */
export function initResult(session: Rec = {}, config: Rec = {}): Rec {
  return {
    session: { id: "fx-1", name: "fixture session", model: "fixture-model", interaction_mode: "chat", venue: "local", ...session },
    config: { project_id: "example", ...config },
    messages: [],
    bridge_protocol: 1,
  };
}

/** A clock the test moves. */
export function clock(start = T0) {
  const state = { at: start };
  return { state, now: (): number => state.at };
}

interface Play {
  bridge: FakeBridge;
  runtime: SessionRuntime;
  /** Recording request id → the request the runtime made for it. */
  pending: Map<unknown, PendingRequest>;
  initId: unknown;
}

type Step = (play: Play, line: Rec) => void;

const ANSWERS: Readonly<Record<string, Step>> = {
  approval_response: (play, line) => {
    const answer = line.approval_response as { id: string; decision: ApprovalWireDecision };
    play.runtime.answerApproval(answer.id, answer.decision);
  },
  ask_user_response: (play, line) => {
    const answer = line.ask_user_response as { id: string; answer: string };
    play.runtime.answerQuestion(answer.id, answer.answer);
  },
};

function playRequest(play: Play, line: Rec): void {
  const params = (line.params ?? {}) as Rec;
  if (line.method === "initialize") {
    play.initId = line.id;
    return;
  }
  if (line.method === "send_message") expectSent(play.runtime.submit(String(params.text)));
  else void play.runtime.request(String(line.method), params).catch(() => {});
  play.pending.set(line.id, play.bridge.last());
}

function expectSent(outcome: string): void {
  if (outcome !== "sent") throw new Error(`the recording's send_message was ${outcome}`);
}

function playIn(play: Play, line: Rec): void {
  if (typeof line.method === "string") return playRequest(play, line);
  const key = Object.keys(ANSWERS).find((name) => Object.hasOwn(line, name));
  if (key) (ANSWERS[key] as Step)(play, line);
}

function playReply(play: Play, line: Rec): void {
  if (line.id === play.initId) {
    play.bridge.emit("init_state", line.result);
    return;
  }
  const request = play.pending.get(line.id);
  if (!request) throw new Error(`a reply to a request the runtime did not make: ${String(line.id)}`);
  if (line.ok) request.resolve(line.result);
  else request.reject(bridgeReplyError(line));
}

/** Feed a recording to the runtime through the fake bridge. `at` receives
 * each line's time first, so the runtime's clock is the recording's. */
export async function playRecording(
  entries: readonly WireEntry[],
  bridge: FakeBridge,
  runtime: SessionRuntime,
  at: (ms: number) => void,
): Promise<void> {
  const play: Play = { bridge, runtime, pending: new Map(), initId: undefined };
  for (const entry of entries) {
    at(entry.at);
    if (entry.dir === "in") playIn(play, entry.line);
    else if (Object.hasOwn(entry.line, "id")) playReply(play, entry.line);
    else bridge.deliver(entry.line);
    await settle();
  }
}
