/**
 * The per-session runtime of shell2 (UI overhaul plan 2026-11-24, UI-D9):
 * one bridge client, one `project()` projection, one reducer state. It
 * subscribes to the bridge client directly and never touches the classic
 * shell's stores.
 *
 *   bridge line → WireTap → project() → ops → applyOps → SessionView
 *
 * Framework-free: the app hands in `onChange` and reads the getters. The
 * runtime also owns what only it can know: whether a turn is in flight, the
 * queue behind it, the bridge's health and the tokens of the running turn.
 *
 * The queue is first in, first out, and it outlives the bridge process: a
 * message typed during a turn, during the start or on a dead bridge is
 * sent, in order, when the bridge is up and idle.
 */

import {
  type Projection,
  type WireEntry,
  createProjection,
  project,
  projectBridgeExit,
} from "../../../../r4-console-core/src/project/index";
import {
  type SessionView,
  type ViewOp,
  type ViewState,
  applyOps,
  emptyViewState,
  runningTurn,
  sessionView,
} from "../../../../r4-console-core/src/view/index";
import { staleSessionView } from "../../../../r4-console-core/src/view/state";
import type { TaskSources } from "../../../../r4-console-core/src/tasks/index";
import type { ApprovalWireDecision } from "../../bridge/wire";
import { detailRequests, foldReply, listRequests, pollOps } from "../tasks/poll";
import { POLL_TIMEOUT_MS, type PollRequest } from "../tasks/types";
import { type BridgePort, WireTap } from "./wire-tap";

/** `offline`: started with no bridge (`R4_TUI_BACKEND=offline`). */
export type BridgeStatus = "starting" | "up" | "down" | "offline";

export type SubmitOutcome = "sent" | "queued" | "refused";

export interface RuntimeOptions {
  /** null: no bridge at all (offline). */
  bridge: BridgePort | null;
  now?: () => number;
  onChange?: () => void;
}

/** Rows of a sub-agent's log read per page (src/lib/subagent-inspector.ts). */
const AGENT_PAGE_LIMIT = 200;

/** The session a boot failure is shown in: the bridge never named one. */
export const BOOT_SID = "shell2-boot";

type Rec = Record<string, unknown>;

function firstLine(text: string): string {
  return (text.split("\n")[0] ?? "").trim();
}

function messageOf(err: unknown): string {
  return firstLine(err instanceof Error ? err.message : String(err));
}

/** A bridge that never started has no session and no turn to fail. These
 * ops draw the failure where every other failure is drawn: an error row in
 * the Thread, typed `bridge_exit` because the process is in fact not there. */
export function bootFailureOps(message: string, at: number): Rec[] {
  const turnId = `${BOOT_SID}:t1`;
  const blockId = `${turnId}:b1`;
  const session = { id: BOOT_SID, project: "", title: "", venue: "", model: "", mode: "chat", state: "error", ctxPct: 0, detail: "full" };
  const error = { kind: "bridge_exit" };
  const rows: Rec[] = [
    { op: "session.snapshot", session, turns: [], tasks: [], asks: [], artifacts: [] },
    { op: "turn.open", turn: { id: turnId, user: "" } },
    { op: "block.add", block: { id: blockId, turnId, kind: "error", summary: `R4 bridge did not start: ${message}`, error } },
    { op: "block.close", blockId, state: "failed" },
    { op: "turn.close", turnId, status: "failed" },
  ];
  return rows.map((row, index) => ({ v: 1, sid: BOOT_SID, seq: index + 1, at, ...row }));
}

function costTotal(entry: WireEntry): number | undefined {
  if (entry.dir !== "out" || entry.line.type !== "cost") return undefined;
  const total = (entry.line.payload as Rec | null)?.total_tokens;
  return typeof total === "number" && Number.isFinite(total) ? total : undefined;
}

export class SessionRuntime {
  private state: ViewState = emptyViewState();
  private readonly projection: Projection = createProjection();
  private readonly tap: WireTap | null;
  private readonly bridge: BridgePort | null;
  private readonly now: () => number;
  private readonly onChange: () => void;
  private sid = "";
  private bridgeStatus: BridgeStatus;
  private sending = false;
  private readonly queue: string[] = [];
  /** Session token totals: at the start of the running turn, and now. */
  private tokens = { base: 0, total: 0 };
  /** What the task poll read of the stores (lane UX-S4). */
  private sources: TaskSources = {};
  private polling = false;
  /** Child sessions whose log page is still out (`inspectAgent`). */
  private readonly inspecting = new Set<string>();
  private readonly onExit = (): void => this.bridgeExited();

  constructor(opts: RuntimeOptions) {
    this.bridge = opts.bridge;
    this.now = opts.now ?? Date.now;
    this.onChange = opts.onChange ?? (() => {});
    this.tap = opts.bridge ? new WireTap(opts.bridge, (entry) => this.feed(entry), this.now) : null;
    this.bridgeStatus = opts.bridge ? "starting" : "offline";
  }

  // ── what the screen reads ────────────────────────────────────────────────

  /** The session id the bridge named; "" before the first snapshot. */
  get sessionId(): string {
    return this.sid;
  }

  get status(): BridgeStatus {
    return this.bridgeStatus;
  }

  /** The folded session; a placeholder before the first snapshot. */
  view(): SessionView {
    return sessionView(this.state, this.sid) ?? staleSessionView(this.sid);
  }

  /** A turn was sent and has not answered, or a turn is open in the view. */
  busy(): boolean {
    return this.sending || runningTurn(this.view()) !== undefined;
  }

  queued(): readonly string[] {
    return this.queue;
  }

  /** Tokens the running turn used so far; undefined when nothing was counted. */
  liveTokens(): number | undefined {
    const used = this.tokens.total - this.tokens.base;
    return this.busy() && used > 0 ? used : undefined;
  }

  /** The page footer's exceptions: only what is wrong. */
  exceptions(): string[] {
    if (this.bridgeStatus === "down") return ["✗ bridge down"];
    return this.bridgeStatus === "offline" ? ["offline: no bridge"] : [];
  }

  // ── what the user does ───────────────────────────────────────────────────

  /** Start the bridge. Never throws: a failure is drawn in the Thread. */
  async start(): Promise<void> {
    if (!this.bridge || !this.tap) return;
    this.tap.attach();
    this.bridge.on("exit", this.onExit);
    await this.boot();
  }

  /** Start the bridge again after it went down. */
  async restart(): Promise<void> {
    if (this.bridgeStatus !== "down") return;
    this.bridgeStatus = "starting";
    this.onChange();
    await this.boot();
  }

  /** Enter in the composer. Every message goes through the queue, so none
   * overtakes an older one: it is `sent` when it left at once, `queued`
   * when it waits for the running turn or for the bridge. A bridge that is
   * starting sends the queue when it is up; one that is down is restarted
   * first. Refused: a blank message, and offline (no bridge will come). */
  submit(text: string): SubmitOutcome {
    if (text.trim() === "" || this.bridgeStatus === "offline") return "refused";
    this.queue.push(text);
    if (this.bridgeStatus === "down") void this.restart();
    const left = this.pump() && this.queue.length === 0;
    this.onChange();
    return left ? "sent" : "queued";
  }

  /** Up on an empty composer: the last queued message comes back. */
  takeBack(): string | undefined {
    const text = this.queue.pop();
    if (text !== undefined) this.onChange();
    return text;
  }

  /** Esc Esc: stop the running turn. False when nothing runs. */
  stop(): boolean {
    if (!this.tap || !this.busy()) return false;
    this.tap.cancelTurn();
    return true;
  }

  /** The dock (lane UX-S3) answers an approval through the runtime, so the
   * projection sees the answer. */
  answerApproval(id: string | number, decision: ApprovalWireDecision): void {
    this.tap?.answerApproval(id, decision);
  }

  answerQuestion(id: string | number, answer: string | null): void {
    this.tap?.answerQuestion(id, answer);
  }

  /** Any other bridge RPC (pages, pollers): its reply is projected too. */
  request(method: string, params: Rec = {}, timeoutMs?: number): Promise<unknown> {
    if (!this.tap) return Promise.reject(new Error("no bridge (offline)"));
    return this.tap.traced(method, params, timeoutMs);
  }

  /** Every session the reducer holds: the Tasks list and Ctrl+G read it. */
  viewState(): ViewState {
    return this.state;
  }

  /**
   * One poll of the server-owned work (lane UX-S4, the restart rebuild):
   * `teamup.list` and `loops.list`, then the status of every row that has
   * not ended; the replies fold into the sources and the changed Tasks into
   * the session on screen. Resolves to the number of ops folded. Nothing
   * while the bridge is not up, before a session or while a poll runs.
   */
  async pollTasks(): Promise<number> {
    if (this.bridgeStatus !== "up" || this.sid === "" || this.polling) return 0;
    this.polling = true;
    try {
      for (const req of listRequests()) await this.pollOne(req);
      for (const req of detailRequests(this.sources)) await this.pollOne(req);
      return this.injectTasks();
    } finally {
      this.polling = false;
    }
  }

  /** One page of a sub-agent's own log, for its child Thread: the reply is
   * projected like any other. False when no child session is known for the
   * Task (the agent was never announced on this wire) or the bridge is not up.
   * A page still out is not asked for again: a slow bridge would otherwise
   * get one more every 2 s until the first timed out. */
  inspectAgent(taskId: string): boolean {
    const child = Object.keys(this.projection.taskOfChild).find((sid) => this.projection.taskOfChild[sid] === taskId);
    if (child === undefined || this.bridgeStatus !== "up") return false;
    if (this.inspecting.has(child)) return true;
    const after = this.projection.children[child]?.lastEventId ?? 0;
    const params = { session_id: child, after_id: after, limit: AGENT_PAGE_LIMIT };
    this.inspecting.add(child);
    this.request("inspect_subagent", params, POLL_TIMEOUT_MS)
      .catch(() => undefined)
      .finally(() => this.inspecting.delete(child));
    return true;
  }

  async shutdown(): Promise<void> {
    if (!this.bridge) return;
    this.bridge.off("exit", this.onExit);
    this.tap?.detach();
    await this.bridge.shutdown();
  }

  // ── inside ───────────────────────────────────────────────────────────────

  private async boot(): Promise<void> {
    try {
      await this.bridge?.ensureStarted();
      this.bridgeStatus = "up";
      // What was typed while the bridge was away, oldest first.
      this.pump();
    } catch (err) {
      this.bridgeStatus = "down";
      if (this.sid === "") this.fold(bootFailureOps(messageOf(err), this.now()));
    }
    this.onChange();
  }

  private send(text: string): void {
    this.sending = true;
    this.tokens.base = this.tokens.total;
    this.onChange();
    // No timeout: a turn runs as long as its tools do; Esc Esc stops it.
    const done = (): void => this.turnSettled();
    this.request("send_message", { text }, 0).then(done, done);
  }

  /** Send the head of the queue when the bridge is up and no turn runs.
   * The one place a message leaves the queue for the bridge: after Enter,
   * after a turn, and when a start or restart reaches `up`. */
  private pump(): boolean {
    if (this.bridgeStatus !== "up" || this.busy()) return false;
    const next = this.queue.shift();
    if (next === undefined) return false;
    this.send(next);
    return true;
  }

  /** The turn answered (or failed: the projection drew the error). With
   * the bridge down the queue waits for the restart. */
  private turnSettled(): void {
    this.sending = false;
    this.pump();
    this.onChange();
  }

  private bridgeExited(): void {
    if (this.bridgeStatus === "down") return;
    this.fold(projectBridgeExit(this.projection, this.now()));
    this.bridgeStatus = "down";
    this.onChange();
  }

  /** One wire line. After the process ended only its restart speaks: the
   * requests it failed on the way out are not a second error. */
  private feed(entry: WireEntry): void {
    if (this.bridgeStatus === "down") return;
    const total = costTotal(entry);
    if (total !== undefined) this.tokens.total = total;
    this.fold(project(this.projection, entry));
  }

  /** A failed read keeps what the last one gave. */
  private async pollOne(req: PollRequest): Promise<void> {
    try {
      const result = await this.request(req.method, { ...req.params }, req.timeoutMs);
      this.sources = foldReply(this.sources, req, result);
    } catch {
      // the next poll asks again
    }
  }

  /** Fold the polled Tasks into the session on screen. The ops are numbered
   * after the projection's last op, and the projection then counts on from
   * them: else the next op of the wire would look old and the reducer would
   * drop it. */
  private injectTasks(): number {
    const ops = pollOps(sessionView(this.state, this.sid), this.sid, this.sources, this.now());
    const last = ops.at(-1);
    if (!last) return 0;
    this.fold(ops);
    if (this.projection.sid === this.sid) this.projection.seq = Math.max(this.projection.seq, last.seq);
    return ops.length;
  }

  private fold(ops: readonly (ViewOp | Rec)[]): void {
    if (ops.length === 0) return;
    for (const op of ops) if (op.op === "session.snapshot" && typeof op.sid === "string") this.sid = op.sid;
    this.state = applyOps(this.state, ops);
    this.onChange();
  }
}
