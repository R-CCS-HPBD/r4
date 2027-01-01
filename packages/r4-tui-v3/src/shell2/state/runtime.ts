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
  planRing,
  projectBridgeExit,
  projectRemoteLeft,
  projectTeamEvent,
  remoteTurnOpen,
  teamRing,
} from "../../../../r4-console-core/src/project/index";
import type { ChromeFacts } from "../../../../r4-console-core/src/render/chrome";
import {
  type SessionView,
  type UserTurn,
  type ViewOp,
  type ViewState,
  applyOps,
  emptyViewState,
  openAsks,
  runningTurn,
  turnsOf,
  sessionView,
  userTurns,
} from "../../../../r4-console-core/src/view/index";
import { type RemedyAsk, projectRemedy, remedyAsks, remedyLine } from "../../../../r4-console-core/src/project/remedy";
import { projectOver } from "../../../../r4-console-core/src/project/rewind";
import { staleSessionView } from "../../../../r4-console-core/src/view/state";
import { type TaskSources, foldTeamEvent } from "../../../../r4-console-core/src/tasks/index";
import type { ApprovalWireDecision } from "../../bridge/wire";
import { type PlanAction, isPlanAction } from "../dock/types";
import {
  OWNER_LIST_CURSOR_MAX,
  OWNER_LIST_MAX_PAGES,
  OWNER_LIST_MAX_ROWS,
  detailRequests,
  foldReply,
  listRequests,
  pollOps,
} from "../tasks/poll";
import { type TaskOrigins, type TaskScope, noteOrigins } from "../tasks/scope";
import { POLL_TIMEOUT_MS } from "../tasks/types";
import { SESSION_INBOX_WAKE_TEXT, wakeEnabled, wakeFor } from "./inbox-wake";
import { type RemoteTiming, RemoteWatch } from "./remote-watch";
import { setActiveAccount } from "./account";
import { AGENT_NOT_UP, AGENT_STOPPED, AGENT_STOPPED_NOTICE, OFFLINE, OFFLINE_NEEDS } from "./status-words";
import { type SessionFacts, absorbCall, absorbEvent, absorbReply, emptyFacts, factExceptions, modeNote, searchMatters, signedInNotice, webChoiceNeeded } from "./session-facts";
import { type WireNotice, noteOps, wireNotice } from "./wire-notices";
import { type BridgePort, WireTap } from "./wire-tap";
import { parseShellRelay } from "../thread/local-rows";
import { AUTOPILOT_MARK, PLAN_KEPT_NOTE, PLAN_KEPT_NOTE_KEY, PLAN_MODE_NOTE, PLAN_MODE_NOTE_KEY, planNoteDue } from "./mode-notice";

export type { PlanAction } from "../dock/types";
export type { UserTurn } from "../../../../r4-console-core/src/view/index";

/** `offline`: started with no bridge (`R4_TUI_BACKEND=offline`). */
export type BridgeStatus = "starting" | "up" | "down" | "offline";

/** `held`: a submit gate kept the text; it was neither sent nor queued. */
export type SubmitOutcome = "sent" | "queued" | "refused" | "held";

/**
 * Something that may hold a message before it is sent (2026-12-04, gaps T1
 * and C6): an armed team-up, a web-access question. `check` answers `held`
 * to keep the text; the gate then calls `release(text)` (at most once) to
 * submit it after all, past the gate. `exception` is the footer's word
 * while the gate is armed (`armed: team hpc`, `web: not chosen`). A
 * `relay` (a `!cmd` result, a command's follow-up) is never an armed
 * team-up's goal, but still waits for the web choice (review F5).
 */
export interface SubmitGate {
  check(text: string, release: (text: string) => void, relay?: boolean): "pass" | "held";
  exception?(): string | undefined;
}

export interface RuntimeOptions {
  /** null: no bridge at all (offline). */
  bridge: BridgePort | null;
  now?: () => number;
  onChange?: () => void;
  /** The remote watch's cadence (tests shorten it). */
  remoteTiming?: RemoteTiming;
  /** The environment the inbox wake reads (`R4_SESSION_BUS_WAKE`). */
  env?: Readonly<Record<string, string | undefined>>;
  /** Something the console says with a severity (2026-12-24, audit G11,
   * G12): a job that ended, a search server's start, a backgrounded turn
   * that finished. The app shows it as a toast and keeps it for `/log`. */
  onNotice?: (notice: WireNotice) => void;
  /** A turn goes to the background (`message`: what was asked). The answer
   * is called once with how it ended, for `/bg`. */
  onBackground?: (message: string) => (end: TurnEnd) => void;
  /** Every `project_job_event` (2026-12-25), and null when the bridge that
   * ran the jobs ended. */
  onProjectJob?: (event: unknown) => void;
  /** The turn the user stopped (Esc Esc, Ctrl+C) is over (2026-12-30,
   * rubric-22). `returned`: the messages that waited behind it, oldest
   * first; they were not sent and are no longer queued: the app puts them
   * back in the composer. `dropped`: the `!command` results that waited
   * with them (as queued); they are not sent either, and the listener
   * says so. With no listener the queue is emptied all the same: nothing
   * queued before a stop ever leaves after it (plain mode hung on it). */
  onStopped?: (end: TurnEnd, returned: readonly string[], dropped: readonly string[]) => void;
  /** True: a plan asked for outside plan mode gets the Thread note that
   * names the key to plan mode (persona-05). Only a console that has that
   * key turns it on: plain mode cannot change the mode, so it gets no
   * note (2026-12-30: it advised `shift+tab` there). */
  planNote?: boolean;
}

/** What waited behind a turn the user stopped. */
export interface StoppedQueue {
  /** The messages the user typed, oldest first: words to edit. */
  returned: string[];
  /** The waiting results of `!command`s: a result goes to R4 as it was
   * or not at all (`thread/local-rows.ts` `takenBack`), and after a stop
   * it would be a turn nobody asked for. */
  dropped: string[];
}

/** Empty `queue` (in place) after a stop: nothing in it is sent. */
export function takeStopped(queue: string[]): StoppedQueue {
  const all = queue.splice(0, queue.length);
  return {
    returned: all.filter((one) => parseShellRelay(one) === undefined),
    dropped: all.filter((one) => parseShellRelay(one) !== undefined),
  };
}

/** The slow reads of the frame's exceptions (`get_status`, and
 * `search_server.status` for a Public local session; audit G08, G09): at
 * most this often, on the task poll's tick (never faster than its 5 s),
 * and never while the bridge is not up. */
export const STATUS_POLL_MS = 30_000;
/** Ctrl+Enter joins the queued messages into the one it sends (classic `joinQueued`). */
const QUEUE_JOIN = "\n\n";

/** The queue as Ctrl+Enter sends it: the messages the user typed become
 * one. A `!command`'s waiting result stays a message of its own, in its
 * place (2026-12-30, rubric-15): joined to typed words it would be drawn
 * as the user's words, or the words as the command's output. */
export function joinQueued(queue: readonly string[]): string[] {
  const out: string[] = [];
  let typed: string[] = [];
  const flush = (): void => {
    if (typed.length > 0) out.push(typed.join(QUEUE_JOIN));
    typed = [];
  };
  for (const one of queue) {
    if (parseShellRelay(one) === undefined) typed.push(one.trim());
    else {
      flush();
      out.push(one);
    }
  }
  flush();
  return out;
}
export const BACKGROUND_DONE = "✓ background turn finished";
export const BACKGROUND_FAILED = "✗ background turn failed: the Thread says why";
export const BACKGROUND_STOPPED = "background turn stopped";
export type TurnEnd = "done" | "failed" | "stopped";
/** What is said of a backgrounded turn, by how it ended (2026-12-25: a
 * failed, stopped or cut turn was said to have finished). */
const BACKGROUND_ENDS: Readonly<Record<TurnEnd, WireNotice>> = {
  done: { severity: "success", text: BACKGROUND_DONE },
  failed: { severity: "error", text: BACKGROUND_FAILED },
  stopped: { severity: "info", text: BACKGROUND_STOPPED },
};

/** Facts of the whole bridge, not of the session a call was sent in. */
const PROCESS_READS: ReadonlySet<string> = new Set(["get_status", "search_server.status", "search_server.down"]);

/** Consecutive task polls with no read answered before the footer says so (CN7). */
export const UNREACHABLE_POLLS = 3;
export const UNREACHABLE = "gateway unreachable";
const BACKOFF_BASE_MS = 5_000;
const BACKOFF_MAX_MS = 60_000;
/** A rewind's cut and its snapshot (classic `rewindTo`). */
const REWIND_TIMEOUT_MS = 30_000;
/** The registry lookup of an error row (the classic error card's 8 s). */
const REMEDY_TIMEOUT_MS = 8_000;
const REMOTE_PREFIX = "remote:";

/** A dock answer for a remote Ask (`approval:remote:<id>`, `question:remote:<id>`). */
function remoteWireId(id: string | number): string | null {
  const text = String(id);
  return text.startsWith(REMOTE_PREFIX) ? text.slice(REMOTE_PREFIX.length) : null;
}

/** The bridge answered, but does not have the method: it is reachable. */
function unknownMethod(err: unknown): boolean {
  return /unknown method/i.test(err instanceof Error ? err.message : String(err));
}

/** Detail reads whose replies adopt a run into Tasks (D5): a run opened by
 * id or started elsewhere is a Task as soon as its detail is read. */
const ADOPTED_DETAILS: ReadonlySet<string> = new Set(["workflow.detail", "get_job", "teamup.status", "loops.status", "research_loop.status"]);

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

/** One count of the `cost` envelope; undefined for any other line. */
function costCount(entry: WireEntry, key: "total_tokens" | "context_used_tokens"): number | undefined {
  if (entry.dir !== "out" || entry.line.type !== "cost") return undefined;
  const total = (entry.line.payload as Rec | null)?.[key];
  return typeof total === "number" && Number.isFinite(total) ? total : undefined;
}

interface PollRead {
  method: string;
  params: Readonly<Record<string, unknown>>;
  timeoutMs: number;
}

interface PollOwner {
  sid: string;
  project: string;
}

function sameOwner(left: PollOwner, right: PollOwner): boolean {
  return left.sid === right.sid && left.project === right.project;
}

function projectSwitchTarget(params: Rec, result: unknown): string {
  const returned = isRec(result) ? result.project_id : undefined;
  if (typeof returned === "string") return returned;
  return typeof params.project_id === "string" ? params.project_id : "";
}

interface InventoryShape {
  rowsKey: "executions" | "jobs";
  countKey: "count" | "total";
  idKey: "execution_id" | "job_id";
}

interface InventoryPage {
  rows: Rec[];
  next: string | null;
}

const INVENTORY_SHAPES: Readonly<Record<string, InventoryShape>> = {
  "workflow.executions.list": { rowsKey: "executions", countKey: "count", idKey: "execution_id" },
  "jobs.durable.list": { rowsKey: "jobs", countKey: "total", idKey: "job_id" },
};

function isRec(value: unknown): value is Rec {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validInventoryRow(row: unknown, idKey: string, ownerProject: string): row is Rec {
  if (!isRec(row)) return false;
  const id = row[idKey];
  const status = row.status;
  if (typeof id !== "string" || id === "" || typeof status !== "string" || status === "") return false;
  const rowProject = row.project_id;
  return rowProject === undefined || ownerProject === "" || rowProject === ownerProject;
}

function inventoryRows(result: Rec, shape: InventoryShape, limit: number, ownerProject: string): Rec[] | undefined {
  const rows = result[shape.rowsKey];
  if (!Array.isArray(rows) || result[shape.countKey] !== rows.length || rows.length > limit) return undefined;
  if (!rows.every((row) => validInventoryRow(row, shape.idKey, ownerProject))) return undefined;
  return rows as Rec[];
}

function inventoryCursor(result: Rec): string | null | undefined {
  const cursor = result.next_cursor;
  if (cursor === undefined || cursor === null || cursor === "") return null;
  if (typeof cursor !== "string" || cursor.length > OWNER_LIST_CURSOR_MAX) return undefined;
  return cursor;
}

function inventoryPage(result: unknown, method: string, limit: number, ownerProject: string): InventoryPage | undefined {
  if (!isRec(result)) return undefined;
  const shape = INVENTORY_SHAPES[method];
  if (!shape) return undefined;
  const rows = inventoryRows(result, shape, limit, ownerProject);
  const next = inventoryCursor(result);
  if (!rows || next === undefined) return undefined;
  return { rows, next };
}

function continuedCursor(next: string | null, seen: ReadonlySet<string>): string | null | undefined {
  if (next === null) return null;
  if (seen.has(next)) return undefined;
  return next;
}

function completeInventoryResult(method: string, rows: readonly Rec[], limit: number): Rec | undefined {
  if (method === "workflow.executions.list") {
    return { status: "ok", count: rows.length, executions: rows, next_cursor: null };
  }
  if (method === "jobs.durable.list") {
    return { jobs: rows, total: rows.length, limit, offset: 0, next_cursor: null };
  }
  return undefined;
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
  /** The project of each Task whose source names one (`tasks/scope.ts`,
   * 2026-12-25): a Task has no such field. Kept across sessions. */
  private origins: TaskOrigins = new Map();
  /** The Tasks the list shows, for the order of the detail reads. */
  private pollFocus: () => readonly string[] = () => [];
  private sourceOwner: PollOwner = { sid: "", project: "" };
  /** A successful switch waits for its canonical session snapshot; polls stay closed. */
  private refreshingProject: string | null = null;
  private polling = false;
  /** Child sessions whose log page is still out (`inspectAgent`). */
  private readonly inspecting = new Set<string>();
  private readonly onExit = (): void => this.bridgeExited();
  /** What the replies say beyond the view contract (`session-facts.ts`). */
  private facts: SessionFacts = emptyFacts();
  private gate: SubmitGate | null = null;
  private readonly remote: RemoteWatch | null;
  /** Task polls in a row that no read answered, and the poll's own count. */
  private failedPolls = 0;
  private pollReads = { ok: 0, failed: 0 };
  private backoffUntil = 0;
  /** The inbox arrival the last wake was for. */
  private wokenFor = "";
  private readonly wake: boolean;
  private readonly onNotice: (notice: WireNotice) => void;
  private readonly onProjectJob: (event: unknown) => void;
  /** The tokens in the context window, of the last `cost` line (audit G07). */
  private ctxTokens = 0;
  /** The last slow status read, and whether one is out. */
  private statusAt = Number.NEGATIVE_INFINITY;
  private statusReading = false;
  private worktreeReadFor = "";
  /** The local `!command`s of this console that run (audit G18), oldest
   * first, by a number of their own: two may run at once, and the end of
   * one is not the end of the other (2026-12-25). */
  private readonly shells = new Map<number, { command: string; startedAt: number }>();
  private shellCount = 0;
  /** The running turn was sent to the background (keys audit row 2). */
  private backgrounded = false;
  /** The message of the running turn, as `/bg` names it. */
  private sentText = "";
  private readonly onBackground: (message: string) => (end: TurnEnd) => void;
  /** Tells `/bg` how the backgrounded turn ended. */
  private backgroundEnded: (end: TurnEnd) => void = () => {};
  /** The user asked the running turn to stop: what waits behind it is
   * theirs again when it ends (`settleStop`). */
  private userStop = false;
  private readonly onStopped: RuntimeOptions["onStopped"];
  private readonly planNotes: boolean;
  /** Plans kept without running in this process (the key of each line). */
  private plansKept = 0;
  /** When the last turn ended; null before any did, and for another session. */
  private endedAt: { sid: string; at: number } | null = null;
  /** What the user said to start the running turn; "" for a plan's
   * execution, a rewind and every other request. */
  private askedText = "";

  constructor(opts: RuntimeOptions) {
    this.bridge = opts.bridge;
    this.now = opts.now ?? Date.now;
    this.onChange = opts.onChange ?? (() => {});
    this.tap = opts.bridge ? new WireTap(opts.bridge, (entry) => this.feed(entry), this.now) : null;
    this.bridgeStatus = opts.bridge ? "starting" : "offline";
    this.wake = wakeEnabled(opts.env);
    this.onNotice = opts.onNotice ?? (() => {});
    this.onBackground = opts.onBackground ?? (() => () => {});
    this.onProjectJob = opts.onProjectJob ?? (() => {});
    this.onStopped = opts.onStopped;
    this.planNotes = opts.planNote === true;
    this.remote = opts.bridge ? new RemoteWatch(this.remotePorts(), opts.remoteTiming) : null;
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

  /** When the last turn of the session on screen ended; null: none did. */
  turnEndedAt(): number | null {
    return this.endedAt !== null && this.endedAt.sid === this.sid ? this.endedAt.at : null;
  }

  /** Tokens the running turn used so far; undefined when nothing was counted. */
  liveTokens(): number | undefined {
    const used = this.tokens.total - this.tokens.base;
    return this.busy() && used > 0 ? used : undefined;
  }

  /** The page footer's exceptions: only what is wrong (or armed). A dead
   * bridge is the only one shown then: nothing else can be read. */
  exceptions(): string[] {
    if (this.bridgeStatus === "down") return [AGENT_STOPPED];
    if (this.bridgeStatus === "offline") return [OFFLINE];
    const gate = this.gate?.exception?.();
    const unreachable = this.failedPolls >= UNREACHABLE_POLLS ? [UNREACHABLE] : [];
    // Autopilot is marked for as long as it is on (2026-12-30, rubric-23).
    const autopilot = this.view().session.mode === "autopilot" ? [AUTOPILOT_MARK] : [];
    return [...unreachable, ...factExceptions(this.facts, this.now()), ...autopilot, ...(gate ? [gate] : [])];
  }

  /** What the fixed rows show beside the view (2026-12-24): the context's
   * tokens (G07), who granted autopilot (G27), a running `!command` (G18). */
  chrome(): ChromeFacts {
    const note = modeNote(this.facts, this.view().session.mode);
    // The newest: the one Ctrl+C stops.
    const shell = [...this.shells.values()].at(-1);
    return {
      ...(this.ctxTokens > 0 ? { ctxTokens: this.ctxTokens } : {}),
      ...(note === "" ? {} : { modeNote: note }),
      ...(shell === undefined ? {} : { shell }),
    };
  }

  /** The facts behind the exceptions, for `/status` (read-only). */
  sessionFacts(): Readonly<SessionFacts> {
    return this.facts;
  }

  /** A local `!command` started (`command` is already masked); the answer
   * is what `shellEnded` takes. */
  shellStarted(command: string): number {
    this.shellCount += 1;
    this.shells.set(this.shellCount, { command, startedAt: this.now() });
    this.onChange();
    return this.shellCount;
  }

  shellEnded(id: number): void {
    if (this.shells.delete(id)) this.onChange();
  }

  shellRunning(): boolean {
    return this.shells.size > 0;
  }

  /** ADR-099 D-2: the session has no web-access choice yet (gap C6). */
  webChoiceNeeded(): boolean {
    return webChoiceNeeded(this.facts);
  }

  /** The prompts of the session on screen, oldest first: what a rewind lists. */
  userTurns(): readonly UserTurn[] {
    return userTurns(this.view());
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
  submit(text: string, relay = false): SubmitOutcome {
    if (text.trim() === "" || this.bridgeStatus === "offline") return "refused";
    if (this.gate?.check(text, (kept) => void this.enqueue(kept), relay) === "held") {
      this.onChange();
      return "held";
    }
    return this.enqueue(text);
  }

  /** Install (or remove, with null) the gate every submit passes first. */
  setSubmitGate(gate: SubmitGate | null): void {
    this.gate = gate;
    this.onChange();
  }

  /** A submit past the gate (a released text, an inbox wake). */
  private enqueue(text: string): SubmitOutcome {
    if (text.trim() === "" || this.bridgeStatus === "offline") return "refused";
    this.queue.push(text);
    if (this.bridgeStatus === "down") void this.restart();
    const left = this.pump() && this.queue.length === 0;
    this.onChange();
    return left ? "sent" : "queued";
  }

  /**
   * Rewind (gap C5): cut the session at the user turn `turnId` (that turn
   * and everything after it) with `session.truncate`; its reply is the cut
   * session's snapshot, folded with the turns before the cut as they are on
   * screen (`projectOver`, 2026-12-25: the journal has no tool rows). Resolves to the
   * prompt of that turn, for the composer. Rejects while a turn runs, for a
   * turn the session does not have, and when the bridge refuses (a remote
   * session, a compacted history).
   */
  async rewindTo(turnId: string): Promise<string> {
    const turn = this.userTurns().find((candidate) => candidate.id === turnId);
    if (turn === undefined) throw new Error(`no prompt ${turnId} in this session`);
    if (this.busy()) throw new Error("a turn is running: stop it (Esc Esc) first");
    await this.request("session.truncate", { turn_id: turnId }, REWIND_TIMEOUT_MS);
    return turn.text;
  }

  /** `/undo`: rewind the last prompt; undefined when there is none. */
  async undoLast(): Promise<string | undefined> {
    const last = this.userTurns().at(-1);
    return last === undefined ? undefined : this.rewindTo(last.id);
  }

  /** Up on an empty composer: the last queued message comes back. */
  takeBack(): string | undefined {
    const text = this.queue.pop();
    if (text !== undefined) this.onChange();
    return text;
  }

  /** Ctrl+Enter (audit G20, classic `sendQueuedNow`): the queued messages
   * become one, the running turn is stopped, and the message goes out as
   * soon as the stop is answered. False when nothing is queued. */
  sendQueuedNow(): boolean {
    if (this.queue.length === 0) return false;
    // The later, more explicit key wins over an Esc Esc before it: the
    // toast says the message goes next, so it does.
    this.userStop = false;
    this.queue.push(...joinQueued(this.queue.splice(0)));
    if (!this.stopTurn()) this.pump();
    this.onChange();
    return true;
  }

  /** Ctrl+B: the user goes on while the turn runs, and is told when it
   * ends and how (`BACKGROUND_ENDS`). The turn itself is not changed: a session
   * runs one turn at a time, so a new message still waits behind it. False
   * when no turn runs. */
  background(): boolean {
    if (!this.busy()) return false;
    if (!this.backgrounded) this.backgroundEnded = this.onBackground(this.sentText);
    this.backgrounded = true;
    return true;
  }

  /** The turn is no longer a background one; true when it was. */
  private leaveBackground(end: TurnEnd): boolean {
    const was = this.backgrounded;
    this.backgrounded = false;
    if (was) this.backgroundEnded(end);
    return was;
  }

  /** Esc Esc, Ctrl+C: stop the running turn. False when nothing runs.
   * What is queued behind it is not sent when it ends: the user stopped,
   * so the messages go back to them (`onStopped`; 2026-12-30, rubric-22:
   * the queued message went out the moment the turn stopped). */
  stop(): boolean {
    if (!this.tap || !this.busy()) return false;
    this.userStop = true;
    return this.stopTurn();
  }

  /** Stop the running turn; the queue goes on behind it (Ctrl+Enter). */
  private stopTurn(): boolean {
    if (!this.tap || !this.busy()) return false;
    // A remote turn runs on the server: this console stops watching it.
    if (remoteTurnOpen(this.projection)) {
      this.leaveBackground("stopped");
      this.fold(projectRemoteLeft(this.projection, this.now()));
      this.turnOver("stopped");
      return true;
    }
    this.tap.cancelTurn();
    return true;
  }

  /** The dock (lane UX-S3) answers an approval through the runtime, so the
   * projection sees the answer. A remote one (`remote:<id>`) goes to
   * `session.venue_decide`. */
  answerApproval(id: string | number, decision: ApprovalWireDecision): void {
    const remote = remoteWireId(id);
    if (remote === null) return this.tap?.answerApproval(id, decision);
    this.answerRemote("session.venue_decide", { approval_id: remote, decision });
  }

  /** A remote question (`remote:<id>`) goes to `session.venue_answer`; a
   * dismissed one (null) stays pending on the server and in the dock's row. */
  answerQuestion(id: string | number, answer: string | null): void {
    const remote = remoteWireId(id);
    if (remote === null) return this.tap?.answerQuestion(id, answer);
    if (answer === null) return;
    this.answerRemote("session.venue_answer", { question_id: remote, answer, session_id: this.sid });
  }

  /** The worker goes on after the answer; with no turn watched here, a
   * fresh snapshot shows what it did. A failed answer leaves the Ask
   * pending: the next read opens it again. */
  private answerRemote(method: string, params: Rec): void {
    const sid = this.sid;
    const refresh = (): void => {
      if (sid === this.sid && !remoteTurnOpen(this.projection)) void this.quiet("load_session", { session_id: sid }, REWIND_TIMEOUT_MS);
    };
    this.request(method, params, POLL_TIMEOUT_MS).then(refresh, () => undefined);
  }

  private async quiet(method: string, params: Rec, timeoutMs: number): Promise<void> {
    try {
      await this.request(method, params, timeoutMs);
    } catch {
      // the caller has nothing to show
    }
  }

  /** Answer only the pending plan of this session. The same in-flight lock
   * and message queue as send_message cover both execution and keep_planning. */
  confirmPlan(action: PlanAction, sessionId = this.sid): boolean {
    if (!isPlanAction(action) || this.bridgeStatus !== "up" || this.busy()) return false;
    const askId = `plan:${sessionId}`;
    const ask = openAsks(this.view()).find((candidate) => candidate.id === askId);
    if (sessionId !== this.sid || ask?.kind !== "plan") return false;
    this.beginRequest();
    // Execution is a full turn: tools may run indefinitely until Esc Esc.
    // The request/reply projection owns every Ask close and reopen.
    const kept = action === "keep_planning";
    this.untilSettled(this.request("confirm_plan", { action }, 0).then((reply) => (kept ? this.planKept(reply) : reply)));
    return true;
  }

  /** A plan was kept without running (revise, or edit the request): one
   * Thread line says so (2027-01-01: the card vanished with no trace). A
   * line of its own each time, so the key counts them. */
  private planKept(reply: unknown): unknown {
    this.plansKept += 1;
    this.fold(noteOps(this.projection, this.now(), `${PLAN_KEPT_NOTE_KEY}-${this.plansKept}`, PLAN_KEPT_NOTE));
    return reply;
  }

  /** Any other bridge RPC (pages, pollers): its reply is projected too. */
  async request(method: string, params: Rec = {}, timeoutMs?: number): Promise<unknown> {
    if (!this.tap) throw new Error(OFFLINE_NEEDS);
    const sid = this.sid;
    const result = await this.tap.traced(method, params, timeoutMs);
    // The answer for a session that was left is not this one's worktree or
    // coding mode (2026-12-25).
    if (sid === this.sid || PROCESS_READS.has(method)) this.setFacts(absorbCall(this.facts, method, params, result));
    if (method === "project_switch") this.refreshingProject = projectSwitchTarget(params, result);
    if (ADOPTED_DETAILS.has(method)) this.adopt(method, result);
    return result;
  }

  /** D5: a detail read of a run (a page, the run form, `/workflow graph`)
   * folds into the task sources, so the run is a Task before the next poll. */
  private adopt(method: string, result: unknown): void {
    const owner = this.currentOwner();
    if (owner.sid === "" || this.refreshingProject !== null) return;
    if (!sameOwner(owner, this.sourceOwner)) {
      this.sources = {};
      this.sourceOwner = owner;
    }
    const next = foldReply(this.sources, { method }, result);
    if (next === this.sources) return;
    this.keepSources(next);
    // A poll injects its own Tasks when it ends.
    if (!this.polling) this.injectTasks();
  }

  /** The durable job row the Tasks poll last read for `jobId`
   * (`jobs.durable.list`, merged with `get_job`), or undefined. Lane runs,
   * 2026-12-24 (WJ-08): the job viewer shows the project, venue, attempts
   * allowed and the run a job belongs to, which `get_job` does not answer. */
  jobRow(jobId: string): unknown {
    return this.sources.jobs?.find((job) => job.id === jobId);
  }

  /** Every session the reducer holds: the Tasks list and Ctrl+G read it. */
  viewState(): ViewState {
    return this.state;
  }

  /** The store rows behind the Tasks (2026-12-24): what a Task row has no
   * field for (a role's model and prompt, a loop's totals, a plan run's
   * agents) is read from here by the detail lines and the viewers. */
  taskSources(): TaskSources {
    return this.sources;
  }

  /** The session's project and the known project of each Task: what the
   * Tasks list leaves out by default (2026-12-25, audit WJ-13). */
  taskScope(): TaskScope {
    return { project: this.view().session.project, origins: this.origins };
  }

  /** Which Tasks a poll reads first when there are more than it reads. */
  setPollFocus(focus: () => readonly string[]): void {
    this.pollFocus = focus;
  }

  private keepSources(next: TaskSources): void {
    this.sources = next;
    this.origins = noteOrigins(this.origins, next, this.sid);
  }

  private recordReading = false;
  /** A session loaded or a turn ended since the plan of record was read. */
  private recordStale = true;

  /** The `team_event` lines kept of one team-up, oldest first. */
  teamEvents(sessionId: string): readonly Rec[] {
    return teamRing(this.projection, sessionId);
  }

  /** The `team_event` lines kept of one plan run, oldest first. */
  planEvents(runId: string): readonly Rec[] {
    return planRing(this.projection, runId);
  }

  /**
   * One poll of the server-owned work (lane UX-S4, the restart rebuild):
   * the two live stores and both complete raw owner inventories, then the
   * status of every live row. Inventory pages accumulate locally and fold as
   * one terminal snapshot; changed Tasks then enter the session on screen.
   * Resolves to the number of ops folded. Nothing while the bridge is not up,
   * before a session or while a poll runs.
   */
  async pollTasks(): Promise<number> {
    const owner = this.currentOwner();
    if (this.bridgeStatus !== "up" || owner.sid === "" || this.polling || this.refreshingProject !== null) return 0;
    if (this.now() < this.backoffUntil) return 0;
    if (!sameOwner(owner, this.sourceOwner)) {
      this.sources = {};
      this.sourceOwner = owner;
    }
    this.polling = true;
    this.pollReads = { ok: 0, failed: 0 };
    try {
      await this.pollLists(owner);
      for (const req of detailRequests(this.sources, this.pollFocus())) await this.pollOne(req, owner);
      if (!this.ownsPoll(owner)) return 0;
      this.readRecord();
      return this.injectTasks();
    } finally {
      this.polling = false;
      this.pollHealth();
    }
  }

  /** The slow reads behind `umrs down`, `hpc down` and `web: no search
   * backend` (audit G08, G09): the app calls it on the task poll's tick; it reads at most every
   * `STATUS_POLL_MS`, one at a time, and none while the bridge is not up
   * or no session is known. A read that fails keeps the last facts: the
   * poll health says `gateway unreachable` by itself. */
  async pollStatus(): Promise<void> {
    if (this.bridgeStatus !== "up" || this.sid === "" || this.statusReading) return;
    if (this.now() - this.statusAt < STATUS_POLL_MS) return;
    this.statusAt = this.now();
    this.statusReading = true;
    try {
      await this.quiet("get_status", {}, POLL_TIMEOUT_MS);
      if (searchMatters(this.facts)) await this.quiet("search_server.status", {}, POLL_TIMEOUT_MS);
      await this.readWorktree();
    } finally {
      this.statusReading = false;
    }
  }

  /** Once per session (audit G13): a session started inside a worktree
   * (`r4 --worktree NAME`) says so before any `worktree_event`. One that
   * failed is asked again by the next status poll. */
  private async readWorktree(): Promise<void> {
    const sid = this.sid;
    if (this.worktreeReadFor === sid) return;
    const read = await this.request("worktree.list", {}, POLL_TIMEOUT_MS).then(
      () => true,
      (err: unknown) => unknownMethod(err),
    );
    if (read && sid === this.sid) this.worktreeReadFor = sid;
  }

  /** CN7: a poll whose reads all failed counts; UNREACHABLE_POLLS in a row
   * make the footer say so and space the polls out; one answered read
   * clears it. A read the bridge has no method for is neither. */
  private pollHealth(): void {
    const { ok, failed } = this.pollReads;
    const was = this.failedPolls;
    if (ok > 0) this.failedPolls = 0;
    else if (failed > 0) this.failedPolls += 1;
    const over = this.failedPolls - UNREACHABLE_POLLS;
    this.backoffUntil = over >= 0 ? this.now() + Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** over) : 0;
    if (was !== this.failedPolls) this.onChange();
  }

  /** One poll read: counted for `pollHealth`; undefined when it failed. */
  private async pollRead(req: PollRead, params: Rec): Promise<{ result: unknown } | undefined> {
    try {
      const result = await this.request(req.method, params, req.timeoutMs);
      this.pollReads.ok += 1;
      return { result };
    } catch (err) {
      if (!unknownMethod(err)) this.pollReads.failed += 1;
      return undefined;
    }
  }

  /** One page of a sub-agent's own log, for its child Thread: the reply is
   * projected like any other. False when no child session is known for the
   * Task (the agent was never announced on this wire) or the bridge is not up.
   * A page still out is not asked for again: a slow bridge would otherwise
   * get one more every 2 s until the first timed out. */
  inspectAgent(taskId: string): boolean {
    const child = this.childOf(taskId);
    return child !== undefined && this.readChild(child);
  }

  private childOf(taskId: string): string | undefined {
    return Object.keys(this.projection.taskOfChild).find((sid) => this.projection.taskOfChild[sid] === taskId);
  }

  /**
   * One page of a sub-agent's log with its session record, for the viewers
   * of its facts and its raw events (2026-12-25, audit AGENT-1, AGENT-2).
   * It goes past the wire tap on purpose: a projected page moves the child's
   * `lastEventId` on, and a later page read here first would drop the rows
   * before it from the child's Thread.
   */
  async agentPage(taskId: string, afterId: number, limit: number): Promise<unknown> {
    if (!this.bridge || this.bridgeStatus !== "up") throw new Error(this.bridge ? AGENT_NOT_UP : OFFLINE_NEEDS);
    const child = this.childOf(taskId);
    if (child === undefined) throw new Error("this console has not seen that sub-agent's own session");
    return this.bridge.request("inspect_subagent", { session_id: child, after_id: afterId, limit, ...this.remoteParam() }, POLL_TIMEOUT_MS);
  }

  /**
   * The log of a stored sub-agent session by its own id (2026-12-24, audit
   * AGENT-4): a child of an earlier session, or one this console never saw
   * spawn. Resolves to the id of the Task the first page made (the agent's
   * id), which a caller then enters like any agent Task; "" when the bridge
   * is not up, the read failed or the reply names no agent.
   */
  async inspectChild(childSessionId: string): Promise<string> {
    const known = (): string => this.projection.taskOfChild[childSessionId] ?? "";
    if (childSessionId === "" || this.bridgeStatus !== "up") return "";
    if (known() !== "") return known();
    await this.request("inspect_subagent", { session_id: childSessionId, after_id: 0, limit: AGENT_PAGE_LIMIT, ...this.remoteParam() }, POLL_TIMEOUT_MS).catch(() => undefined);
    return known();
  }

  /** 2026-12-24 (audit AGENT-3): a child of a session that runs on a venue
   * has its log there; without `remote` the bridge reads only its own store
   * (the classic rule, lib/subagent-inspector.ts `requestPage`). */
  private remoteParam(): { remote?: true } {
    const venue = this.view().session.venue;
    return venue !== "" && venue !== "local" ? { remote: true } : {};
  }

  private readChild(child: string): boolean {
    if (this.bridgeStatus !== "up") return false;
    if (this.inspecting.has(child)) return true;
    const after = this.projection.children[child]?.lastEventId ?? 0;
    const params = { session_id: child, after_id: after, limit: AGENT_PAGE_LIMIT, ...this.remoteParam() };
    this.inspecting.add(child);
    this.request("inspect_subagent", params, POLL_TIMEOUT_MS)
      .catch(() => undefined)
      .finally(() => this.inspecting.delete(child));
    return true;
  }

  async shutdown(): Promise<void> {
    if (!this.bridge) return;
    this.remote?.stop();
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
      this.remote?.arm();
    } catch (err) {
      this.bridgeStatus = "down";
      if (this.sid === "") this.fold(bootFailureOps(messageOf(err), this.now()));
    }
    this.onChange();
  }

  private remotePorts(): ConstructorParameters<typeof RemoteWatch>[0] {
    return {
      request: (method, params, timeoutMs) => this.request(method, params, timeoutMs),
      live: () => this.bridgeStatus === "up" && this.sid !== "" && this.facts.venue !== "" && this.facts.venue !== "local",
      turnOpen: () => remoteTurnOpen(this.projection),
      phase: () => this.facts.venuePhase,
    };
  }

  private beginRequest(): void {
    this.sending = true;
    this.userStop = false;
    this.askedText = "";
    this.tokens.base = this.tokens.total;
    this.onChange();
  }

  private send(text: string): void {
    this.sentText = text;
    this.beginRequest();
    this.askedText = text;
    // No timeout: a turn runs as long as its tools do; Esc Esc stops it.
    this.untilSettled(this.request("send_message", { text }, 0));
  }

  private untilSettled(turn: Promise<unknown>): void {
    turn.then(
      (reply) => this.turnSettled(isRec(reply) && reply.cancelled === true ? "stopped" : undefined),
      () => this.turnSettled("failed"),
    );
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
   * the bridge down the queue waits for the restart. A remote turn's
   * answer is that the server has it: it ends in `feed`. */
  private turnSettled(end?: TurnEnd): void {
    this.sending = false;
    if (!remoteTurnOpen(this.projection)) return this.turnOver(end);
    this.onChange();
  }

  /** The turn is over: say so when it was in the background, then send
   * what waited behind it. */
  private turnOver(end = this.lastEnd()): void {
    const wasBackground = this.leaveBackground(end);
    this.endedAt = { sid: this.sid, at: this.now() };
    this.planNote(end);
    this.settleStop(end);
    this.onChange();
    if (wasBackground) this.onNotice(BACKGROUND_ENDS[end]);
  }

  /** After a turn: send what waited behind it; after a turn the user
   * stopped, hand the typed messages back instead and send nothing (the
   * queue is emptied whether or not anyone listens). */
  private settleStop(end: TurnEnd): void {
    if (!this.userStop) return void this.pump();
    this.userStop = false;
    const left = takeStopped(this.queue);
    this.onStopped?.(end, left.returned, left.dropped);
  }

  /** persona-05: a plan asked for outside plan mode has no card; one
   * Thread note under it says where the card is (`planNote` of the options). */
  private planNote(end: TurnEnd): void {
    const asked = this.askedText;
    this.askedText = "";
    if (!this.planNotes || !planNoteDue(asked, this.view().session.mode, end)) return;
    this.fold(noteOps(this.projection, this.now(), PLAN_MODE_NOTE_KEY, PLAN_MODE_NOTE));
  }

  /** How the session's last turn ended, by the Thread. */
  private lastEnd(): TurnEnd {
    const status = turnsOf(this.view()).findLast((turn) => !turn.id.startsWith("note-"))?.status;
    return status === undefined || status === "running" ? "done" : status;
  }

  private bridgeExited(): void {
    if (this.bridgeStatus === "down") return;
    this.fold(projectBridgeExit(this.projection, this.now()));
    this.bridgeStatus = "down";
    this.onProjectJob(null);
    // Said once, in plain words, with the key that restarts (rubric-13).
    this.onNotice({ severity: "error", text: AGENT_STOPPED_NOTICE });
    this.onChange();
    // A turn whose request is still out ends with it (`turnSettled`).
    if (this.backgrounded && !this.sending) this.turnOver("failed");
  }

  /** The facts of one ok reply; the account it names is the headers'. */
  private absorb(result: unknown): void {
    const before = this.facts.credential;
    this.facts = absorbReply(this.facts, result, this.sid, this.now());
    setActiveAccount(this.facts.username, this.facts.credential);
    const signedIn = signedInNotice(before, this.facts);
    if (signedIn !== "") this.onNotice({ severity: "success", text: signedIn });
  }

  /** Facts read outside a wire line's fold: the frame is told when they changed. */
  private setFacts(next: SessionFacts): void {
    if (next === this.facts) return;
    this.facts = next;
    this.onChange();
  }

  /** A one-way line that is not conversation (2026-12-24): its fact, its
   * Thread note (a job, a run, a project job) and what the console says. */
  private sideLine(line: Rec): void {
    this.facts = absorbEvent(this.facts, line);
    const notice = wireNotice(line, this.sid);
    if (notice?.note !== undefined) this.fold(noteOps(this.projection, this.now(), notice.note, notice.text));
    if (notice !== undefined) this.onNotice(notice);
    if (line.project_job_event !== undefined) this.onProjectJob(line.project_job_event);
  }

  /** One wire line. After the process ended only its restart speaks: the
   * requests it failed on the way out are not a second error. */
  private feed(entry: WireEntry): void {
    if (this.bridgeStatus === "down") return;
    const total = costCount(entry, "total_tokens");
    if (total !== undefined) this.tokens.total = total;
    this.ctxTokens = costCount(entry, "context_used_tokens") ?? this.ctxTokens;
    const watched = remoteTurnOpen(this.projection) ? this.sid : "";
    const ops = projectOver(this.projection, entry, this.view());
    this.fold(ops);
    this.afterFold(ops);
    if (entry.dir !== "out") return;
    this.teamLine(entry);
    if (entry.line.ok === true) this.absorb(entry.line.result);
    this.sideLine(entry.line);
    this.wakeOnInbox(entry.line);
    this.remote?.arm();
    if (watched !== "") this.remoteLine(watched);
  }

  /** 2026-12-25: a remote turn ends on a line of the sync watch, not with
   * the reply of its message, and nothing sent the queue then. After the
   * line is folded, never inside it. `sid`: whose turn was open before it. */
  private remoteLine(sid: string): void {
    queueMicrotask(() => {
      if (sid === this.sid && !this.sending && !remoteTurnOpen(this.projection)) this.turnOver();
    });
  }

  /** What the client adds to the ops of a line (2026-12-24, parity row
   * G17; `project/remedy.ts`): a new error row gets its registry
   * remediation. */
  private afterFold(ops: readonly ViewOp[]): void {
    for (const ask of remedyAsks(ops)) void this.remedy(ask);
  }

  /** `explain.match` for one error row. Advisory: a failed lookup leaves
   * the row as it is. */
  private async remedy(ask: RemedyAsk): Promise<void> {
    const sid = this.sid;
    const reply = await this.request("explain.match", { message: ask.message }, REMEDY_TIMEOUT_MS).catch(() => undefined);
    if (this.sid !== sid) return;
    this.fold(projectRemedy(this.projection, this.now(), ask.blockId, remedyLine(reply)));
  }

  /** One `team_event` line (2026-12-24, audit TEAM-2/3/4, PRUN-2): what the
   * user must not miss is a Thread note, and the same line moves the Tasks
   * rows through the sources the poll fills, so the two never disagree. */
  private teamLine(entry: WireEntry): void {
    if (!isRec(entry.line.team_event)) return;
    this.fold(projectTeamEvent(this.projection, entry));
    const owner = this.currentOwner();
    if (owner.sid === "" || this.refreshingProject !== null) return;
    if (!sameOwner(owner, this.sourceOwner)) {
      this.sources = {};
      this.sourceOwner = owner;
    }
    const next = foldTeamEvent(this.sources, entry.line.team_event);
    if (next === this.sources) return;
    this.keepSources(next);
    // A poll injects its own Tasks when it ends.
    if (!this.polling) this.injectTasks();
  }

  /** C8: another session's message wakes this one when it is idle. The
   * turn starts after this line is folded, never inside it. */
  private wakeOnInbox(line: Rec): void {
    const busy = this.busy() || this.queue.length > 0;
    const latest = wakeFor(line, { sid: this.sid, busy, wokenFor: this.wokenFor, enabled: this.wake });
    if (latest === "") return;
    this.wokenFor = latest;
    queueMicrotask(() => void this.enqueue(SESSION_INBOX_WAKE_TEXT));
  }

  private currentOwner(): PollOwner {
    return { sid: this.sid, project: this.view().session.project };
  }

  private ownsPoll(owner: PollOwner): boolean {
    return this.refreshingProject === null && sameOwner(owner, this.sourceOwner) && sameOwner(owner, this.currentOwner());
  }

  private async pollLists(owner: PollOwner): Promise<void> {
    for (const req of listRequests()) await this.pollList(req, owner);
  }

  private async pollList(req: PollRead, owner: PollOwner): Promise<void> {
    if (INVENTORY_SHAPES[req.method]) return this.pollInventory(req, owner);
    const { ok } = this.pollReads;
    await this.pollOne(req, owner);
    if (this.pollReads.ok > ok) this.noteListed(req.method, owner);
  }

  private listedOf: { owner: PollOwner; methods: Set<string> } | undefined;

  private noteListed(method: string, owner: PollOwner): void {
    if (this.listedOf === undefined || !sameOwner(owner, this.listedOf.owner)) this.listedOf = { owner, methods: new Set() };
    this.listedOf.methods.add(method);
  }

  /** The list reads (`listRequests`) that were answered whole for the
   * session on screen (2026-12-25): without one an empty table is not
   * "none". */
  listed(): ReadonlySet<string> {
    return this.listedOf !== undefined && sameOwner(this.listedOf.owner, this.currentOwner()) ? this.listedOf.methods : new Set();
  }

  /** A refused read and a read whose owner session/project changed are both no page. */
  private async readInventoryPage(req: PollRead, cursor: string | undefined, owner: PollOwner): Promise<unknown> {
    if (!this.ownsPoll(owner)) return undefined;
    const params: Rec = { ...req.params };
    if (cursor !== undefined) params.cursor = cursor;
    const read = await this.pollRead(req, params);
    return read && this.ownsPoll(owner) ? read.result : undefined;
  }

  private foldInventory(req: PollRead, owner: PollOwner, rows: readonly Rec[], limit: number): void {
    if (!this.ownsPoll(owner)) return;
    const result = completeInventoryResult(req.method, rows, limit);
    if (result) this.keepSources(foldReply(this.sources, req, result));
  }

  /** Collect a whole owner snapshot locally. No page becomes visible or gains
   * disappearance authority until the terminal page has passed validation. */
  private async pollInventory(req: PollRead, owner: PollOwner): Promise<void> {
    if (!INVENTORY_SHAPES[req.method]) return;
    const limit = req.params.limit;
    if (typeof limit !== "number") return;
    const rows: Rec[] = [];
    const cursors = new Set<string>();
    let cursor: string | undefined;
    for (let pageNumber = 0; pageNumber < OWNER_LIST_MAX_PAGES; pageNumber += 1) {
      const result = await this.readInventoryPage(req, cursor, owner);
      const page = inventoryPage(result, req.method, limit, owner.project);
      if (!page) return;
      if (rows.length + page.rows.length > OWNER_LIST_MAX_ROWS) return;
      rows.push(...page.rows);
      const next = continuedCursor(page.next, cursors);
      if (next === undefined) return;
      if (next === null) {
        this.foldInventory(req, owner, rows, limit);
        if (completeInventoryResult(req.method, rows, limit)) this.noteListed(req.method, owner);
        return;
      }
      cursors.add(next);
      cursor = next;
    }
  }

  /** A failed read keeps what the last one gave. */
  private async pollOne(req: PollRead, owner: PollOwner): Promise<void> {
    if (!this.ownsPoll(owner)) return;
    // A failed read: the next poll asks again.
    const read = await this.pollRead(req, { ...req.params });
    if (read && this.ownsPoll(owner)) this.keepSources(foldReply(this.sources, req, read.result));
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
    for (const op of ops) {
      if (op.op !== "session.snapshot" || typeof op.sid !== "string") continue;
      // Another session's context is not this one's: its next `cost` line says.
      if (op.sid !== this.sid) this.leftSession();
      this.sid = op.sid;
      if (isRec(op.session) && op.session.project === this.refreshingProject) this.refreshingProject = null;
    }
    this.state = applyOps(this.state, ops);
    this.onChange();
    if (ops.some(recordMoment)) this.recordStale = true;
  }

  /** What was known of the session that was on screen is not the next one's. */
  private leftSession(): void {
    this.ctxTokens = 0;
    this.worktreeReadFor = "";
    // A turn still open there runs on without this console watching it.
    if (!this.sending) this.leaveBackground("stopped");
  }

  /** The plan of record (2026-12-24, audit TODO-2). Its steps change when a
   * session loads and when a turn ends: those two moments mark it stale,
   * and the next task poll that completes reads it once (so at most one
   * poll period later, and never while the bridge has no session). The
   * read is not awaited: a bridge slow to answer does not hold the poll.
   * The reply folds into the task sources (`get_session_plan`,
   * tasks/poll.ts), so the plan is the first row of Tasks. A reply for a
   * session that is no longer on screen is dropped; a failed read is
   * asked again by the next poll. */
  private readRecord(): void {
    const sid = this.sid;
    if (!this.recordStale || !this.tap || sid === "" || this.recordReading) return;
    this.recordReading = true;
    this.recordStale = false;
    this.tap.traced("get_session_plan", {}, RECORD_TIMEOUT_MS).then(
      (result) => {
        this.recordReading = false;
        if (this.sid === sid) this.adopt("get_session_plan", result);
      },
      () => {
        this.recordReading = false;
        this.recordStale = true;
      },
    );
  }
}

const RECORD_TIMEOUT_MS = 10_000;

/** A session snapshot, or the end of a turn of the session (not of a Thread
 * note, which is its own closed turn: `notes.ts`). */
function recordMoment(op: ViewOp | Rec): boolean {
  if (op.op === "session.snapshot") return true;
  return op.op === "turn.close" && typeof op.turnId === "string" && !op.turnId.startsWith("note-");
}
