/**
 * RPC requests and replies: the session snapshot, the turn's start (the
 * user line is in the request, the turn id in `turn_opened`) and its end
 * (the reply), and the `cost` envelope that feeds the turn's usage.
 */

import type { TurnUsage } from "../view/types";
import { type Rec, isId, isRecord } from "../view/fields";
import { RETRIEVED_SUFFIX, citationBody } from "../lib/citation-mark";
import { timingOf } from "./closing";
import { flushEdits } from "./edits";
import { classifyError } from "./errors";
import { historyTurns, queuedTurn, replayWindowTurn } from "./history";
import {
  type ChildLog,
  type Projection,
  type SentSession,
  type TaskTrack,
  MAIN_KEY,
  blockId,
  count,
  emit,
  firstLine,
  newThread,
  own,
  patchSession,
  rec,
  syncRunState,
  text,
} from "./state";
import { forgetNotes, sandboxNote } from "./notes";
import { forgetRemote, isQueuedRemote, remoteQueued } from "./remote";
import { addError, appendText, closeTurn, ensureTurn, openTurn, takeUser } from "./turn";

const MODES = ["chat", "plan", "autopilot"];

function modeOf(session: Rec): string {
  const mode = text(session.interaction_mode);
  return MODES.includes(mode) ? mode : "chat";
}

/** The session fields a state reply carries (`result.session`). */
function sessionFields(session: Rec): Pick<SentSession, "title" | "model" | "mode"> {
  return { title: text(session.name), model: text(session.model), mode: modeOf(session) };
}

const PLAN_OPTIONS = [
  { id: "execute_auto", label: "accept — switch to autopilot and run" },
  { id: "execute_ask", label: "accept — switch to chat (manual approval) and run" },
  { id: "keep_planning", label: "keep planning — revise with the next message" },
];

type PlanAction = "execute_auto" | "execute_ask" | "keep_planning";
interface PlanMemory {
  /** Last owner Ask, compared with fresh snapshots while its execution is out. */
  ask: Rec | null;
  /** Whether the canonical view currently offers that Ask for an answer. */
  open: boolean;
  /** The confirm_plan action whose reply is still out. */
  action: PlanAction | null;
  /** Failed execution is quarantined until a full fresh owner snapshot. */
  executionFailed: boolean;
}
type PlanProjection = Projection & { planMemory?: PlanMemory };

/** Plan lifecycle is session-owned, not an approval/question in `p.asks`.
 * The optional field lives here so the generic Ask lifecycle stays unchanged. */
function planMemory(p: Projection): PlanMemory {
  const scoped = p as PlanProjection;
  scoped.planMemory ??= { ask: null, open: false, action: null, executionFailed: false };
  return scoped.planMemory;
}

/** Only the server's pending-plan facts: no reconstructed steps or diff. */
function planAsk(state: Rec, sid: string): Rec | null {
  if (state.plan_awaiting_confirmation !== true) return null;
  const preview = text(state.plan_pending_request);
  const ask: Rec = { id: `plan:${sid}`, kind: "plan", prompt: "Plan awaiting confirmation" };
  if (preview) ask.preview = preview;
  ask.options = PLAN_OPTIONS;
  ask.allowNote = false;
  return ask;
}

function planAsks(state: Rec, sid: string): Rec[] {
  const ask = planAsk(state, sid);
  return ask ? [ask] : [];
}

function planActionOf(params: Rec): PlanAction | null {
  const action = text(params.action);
  return action === "execute_auto" || action === "execute_ask" || action === "keep_planning" ? action : null;
}

function syncPlanState(p: Projection, at: number, decisionPending = false): void {
  if (planMemory(p).open) {
    patchSession(p, at, { state: "needs_you" });
    return;
  }
  syncRunState(p, at);
  if (decisionPending && Object.keys(p.asks).length === 0) patchSession(p, at, { state: "working" });
}

function samePlan(before: Rec | null, next: Rec): boolean {
  return before !== null && text(before.preview) === text(next.preview);
}

/** An owner snapshot can replenish a resolved Ask with the same stable id. */
function openPlan(p: Projection, at: number, ask: Rec): void {
  const memory = planMemory(p);
  const changed = !memory.open || !samePlan(memory.ask, ask);
  memory.ask = ask;
  memory.open = true;
  if (changed) emit(p, at, "ask.open", { ask });
}

function closePlan(p: Projection, at: number): void {
  const memory = planMemory(p);
  if (!memory.open || p.sid === null) return;
  const fields: Rec = { askId: `plan:${p.sid}` };
  if (memory.action) fields.answer = memory.action;
  else fields.state = "expired";
  emit(p, at, "ask.resolve", fields);
  memory.open = false;
}

function planSnapshot(p: Projection, result: Rec): Rec | null {
  const state = isRecord(result.session) ? result.session : rec(rec(result.state).session);
  if (state.id !== p.sid || !Object.hasOwn(state, "plan_awaiting_confirmation")) return null;
  return state;
}

/** Reconcile only an explicit current plan fact. Older partial replies leave
 * the current owner-backed card alone rather than inventing a close/open. */
function reconcilePlan(p: Projection, at: number, result: Rec): boolean {
  const state = planSnapshot(p, result);
  if (!state || p.sid === null) return false;
  const memory = planMemory(p);
  const ask = planAsk(state, p.sid);
  if (ask && !memory.executionFailed) openPlan(p, at, ask);
  else {
    closePlan(p, at);
    if (!ask) memory.ask = null;
  }
  return true;
}

function isExecution(action: PlanAction | null): boolean {
  return action === "execute_auto" || action === "execute_ask";
}

/** Finish the owner request using only an explicit current plan snapshot.
 * A failed reply supplies no such evidence and never restores the old card. */
function settlePlan(p: Projection, at: number, result: Rec): void {
  const memory = planMemory(p);
  reconcilePlan(p, at, result);
  memory.action = null;
  syncPlanState(p, at);
}

// ── Snapshot ────────────────────────────────────────────────────────────────

function usageSummary(result: Rec): { tokIn: number; tokOut: number } | null {
  const summary = rec(rec(result.usage).summary);
  if (typeof summary.prompt_tokens !== "number") return null;
  return { tokIn: count(summary.prompt_tokens), tokOut: count(summary.completion_tokens) };
}

/** Forget every pairing fact: the bridge now speaks for this session. A
 * session id counts its ops from 1 the first time; the same id keeps
 * counting, also when another session was loaded in between. */
function resetFor(p: Projection, sid: string): void {
  if (p.sid !== null) p.seqBySid[p.sid] = p.seq;
  p.seq = own(p.seqBySid, sid) ?? 0;
  p.sid = sid;
  p.pending = {};
  p.main = newThread(MAIN_KEY);
  p.children = Object.create(null) as Record<string, ChildLog>;
  p.taskOfChild = Object.create(null) as Record<string, string>;
  p.tasks = Object.create(null) as Record<string, TaskTrack>;
  p.asks = {};
  p.approvalArgs = Object.create(null) as Record<string, Rec>;
  p.pendingUser = null;
  p.stopped = false;
  p.failed = false;
  forgetNotes(p);
  forgetRemote(p);
  const memory = planMemory(p);
  memory.ask = null;
  memory.open = false;
  memory.action = null;
  memory.executionFailed = false;
}

/** `initialize` and `load_session` answer the whole session state: one
 * `session.snapshot`. A session that runs in a venue has only the lossy
 * remote projection (`detail: "limited"`, plan section 3.4). */
export function sessionReply(p: Projection, at: number, result: Rec): void {
  const state = rec(result.session);
  if (!isId(state.id)) return;
  resetFor(p, state.id);
  const venue = text(state.venue) || "local";
  const fields = sessionFields(state);
  const asks = planAsks(state, state.id);
  const memory = planMemory(p);
  memory.ask = asks[0] ?? null;
  memory.open = asks.length > 0;
  memory.action = null;
  p.sent = { ...fields, ctxPct: 0, state: memory.open ? "needs_you" : "idle" };
  p.usageBase = usageSummary(result);
  const session = {
    id: state.id,
    project: text(rec(result.config).project_id),
    venue,
    ...p.sent,
    detail: venue === "local" ? "full" : "limited",
  };
  const turns = historyTurns(result.messages, at);
  emit(p, at, "session.snapshot", {
    session,
    turns: [...replayWindowTurn(result, turns, at), ...turns, ...queuedTurn(state, at)],
    tasks: [],
    asks,
    artifacts: [],
  });
  // ADR-101 D-1: a local session whose sandbox is off says so, in the bridge's words.
  sandboxNote(p, at, state);
}

/** The session block of a reply's state: `state.session` (or `state`
 * itself, for a bridge that answers the session fields flat). */
function replySession(result: Rec): Rec {
  const state = rec(result.state);
  return isRecord(state.session) ? state.session : state;
}

function presentMode(session: Rec): string | undefined {
  const raw = session.interaction_mode ?? session.mode;
  return typeof raw === "string" && MODES.includes(raw) ? raw : undefined;
}

function presentText(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/**
 * A slash command answered (gap S2, 2026-12-04): `/mode plan` and
 * `/models x` change the session, and the reply's `state` says how. Its
 * mode and model are patched on every ok reply, so the footer does not
 * wait for the next turn. A state of another session is not this one's.
 * The project is not a patchable field of the view contract
 * (`SESSION_PATCH_KEYS`): a project change needs a fresh snapshot, which
 * the shell asks for (shell2 `state/runtime.ts`).
 */
export function slashStatePatch(p: Projection, at: number, result: Rec): void {
  const session = replySession(result);
  if (session.id !== undefined && session.id !== p.sid) return;
  patchSession(p, at, { mode: presentMode(session), model: presentText(session.model) || undefined });
}

/** Any other reply that carries this session's read-model keeps title,
 * model and mode current (`session.rename`, `set_model`, …). Explicit
 * pending-plan facts reconcile too; partial replies leave the card alone. */
export function patchFromReply(p: Projection, at: number, result: Rec): void {
  const state = isRecord(result.session) ? result.session : rec(rec(result.state).session);
  if (state.id !== p.sid) return;
  patchSession(p, at, sessionFields(state));
  if (reconcilePlan(p, at, result)) syncPlanState(p, at);
}

// ── Turn start and end ──────────────────────────────────────────────────────

/** A turn request: its text is the user line of the turn it starts. */
export function turnRequest(p: Projection, params: Rec): void {
  p.pendingUser = text(params.text) || text(params.command);
  p.stopped = false;
  planMemory(p).action = planActionOf(params);
}

/** An accepted plan immediately stops being answerable. Only a later
 * explicit owner snapshot can offer a pending plan again. */
export function confirmPlanRequest(p: Projection, at: number, params: Rec): void {
  turnRequest(p, params);
  const memory = planMemory(p);
  if (!isExecution(memory.action) || !memory.open || p.sid === null) return;
  emit(p, at, "ask.resolve", { askId: `plan:${p.sid}`, answer: memory.action });
  memory.open = false;
  syncPlanState(p, at, true);
}

/** Legacy `turn_opened`: the turn's id. */
export function turnOpened(p: Projection, at: number, data: Rec): void {
  if (p.main.turnId !== null) return;
  openTurn(p, p.main, at, text(data.turn_id), takeUser(p, p.main));
}

/** The open turn of the session; opened with the pending user line when
 * the bridge sent no `turn_opened` (an older bridge, a slash command). */
function mainTurn(p: Projection, at: number): string {
  return ensureTurn(p, p.main, at);
}

// ── Usage ───────────────────────────────────────────────────────────────────

function ctxPct(payload: Rec): number | undefined {
  const limit = count(payload.context_limit_tokens);
  return limit > 0 ? Math.round((100 * count(payload.context_used_tokens)) / limit) : undefined;
}

/**
 * `cost` goes out at every tool start and at the end of a turn. Only its
 * session totals are safe to use: `turn_tokens` repeats on every line of a
 * round. The first line of a turn gives the base (total minus that round),
 * and the turn's usage is the last total minus the base.
 */
export function costEnvelope(p: Projection, at: number, payload: Rec): void {
  const model = text(payload.model);
  patchSession(p, at, { ctxPct: ctxPct(payload), model: model || undefined });
  const main = p.main;
  if (main.turnId === null) return;
  if (model) main.facts.model = model;
  const total = count(payload.total_tokens);
  const costTotal = count(payload.cost_usd_total);
  main.usage ??= {
    baseTokens: total - count(payload.turn_tokens),
    baseCost: costTotal - count(payload.cost_usd_turn),
    tokens: 0,
    cost: 0,
    priced: false,
  };
  main.usage.tokens = total - main.usage.baseTokens;
  main.usage.cost = costTotal - main.usage.baseCost;
  main.usage.priced = payload.price_known === true;
}

/** The in/out split exists only in the state replies' cumulative
 * `usage.summary`; `cost` lines carry one total. */
function splitOf(p: Projection, result: Rec): { tokIn: number; tokOut: number } | null {
  const now = usageSummary(rec(result.state));
  const base = p.usageBase;
  if (now) p.usageBase = now;
  if (!now || !base) return null;
  const split = { tokIn: now.tokIn - base.tokIn, tokOut: now.tokOut - base.tokOut };
  return split.tokIn + split.tokOut > 0 ? split : null;
}

/** The turn's usage, or undefined when the wire gave none. Without a split
 * the whole count is `tokIn` (README, "Points for the v1 freeze"). */
function usageOfTurn(p: Projection, result: Rec, cited: number): TurnUsage | undefined {
  const track = p.main.usage;
  const split = splitOf(p, result) ?? (track && track.tokens > 0 ? { tokIn: track.tokens, tokOut: 0 } : null);
  if (!split) return undefined;
  const usage: TurnUsage = { ...split, ...timingOf(p.main) };
  // Only an actual positive charge is useful beside the token count. Free
  // and unpriced calls carry no synthetic cost field.
  if (track?.priced && track.cost > 0) usage.cost = Math.round(track.cost * 1e6) / 1e6;
  if (cited > 0) usage.cited = cited;
  return usage;
}

// ── Turn replies ────────────────────────────────────────────────────────────

/** The passage was shown to the model and the answer did not cite it
 * (wire `Citation.kind`, the classic `lib/citation-preview.ts`). */
function isRetrieved(cite: Rec): boolean {
  return cite.kind === "retrieved";
}

function addCitations(p: Projection, at: number, turnId: string, citations: Rec[]): void {
  for (const cite of citations) {
    const sid = text(cite.sid);
    const id = `cite:${text(cite.artifact_id) || sid}`;
    const artifact = { id, kind: "citation", title: text(cite.title) || sid, ref: sid, producedBy: { turnId } };
    emit(p, at, "artifact.add", { artifact });
    const summary = isRetrieved(cite) ? `${artifact.title}${RETRIEVED_SUFFIX}` : artifact.title;
    const block: Rec = { id: blockId(p.main, "cite"), turnId, kind: "artifact", state: "ok", summary, ref: { artifactId: id } };
    // Ci1, Ci3 (2026-12-24): the preview and the source id the wire gave
    // were dropped; they are the block's body (`lib/citation-mark.ts`).
    const body = citationBody({ preview: text(cite.preview), sourceId: text(cite.source_id), projectId: text(cite.project_id) });
    if (body !== "") block.body = body;
    emit(p, at, "block.add", { block });
  }
}

/** The reply of a stopped turn (`cancelled: true`, or after `turn_stopped`)
 * only confirms the stop: its `response` is the bridge's stop marker, not
 * an answer. It closes a turn that is still open and never opens one. */
function stopConfirmed(p: Projection, at: number, result: Rec): void {
  p.pendingUser = null;
  closeTurn(p, p.main, at, "stopped");
  patchFromReply(p, at, result);
  settlePlan(p, at, result);
}

function remoteStarted(p: Projection, at: number, result: Rec): void {
  remoteQueued(p, at, result);
  patchFromReply(p, at, result);
}

/** A turn method answered `ok: true`. A reply to a turn that streamed
 * nothing carries the whole answer in `response`. */
export function turnDone(p: Projection, at: number, result: Rec): void {
  const stopped = p.stopped || result.cancelled === true;
  p.stopped = false;
  if (stopped) return stopConfirmed(p, at, result);
  // A frontend-venue turn was only queued: the sync watch closes it.
  if (isQueuedRemote(result)) return remoteStarted(p, at, result);
  const response = text(result.response);
  // No turn to close: the method ran none at all.
  if (p.main.turnId === null && response === "") {
    p.pendingUser = null;
    patchFromReply(p, at, result);
    settlePlan(p, at, result);
    return;
  }
  const turnId = mainTurn(p, at);
  if (!p.main.spoke) appendText(p, p.main, at, response, true);
  const citations = Array.isArray(result.citations) ? result.citations.filter(isRecord) : [];
  // The files the turn edited come before its sources (G01).
  flushEdits(p, p.main, at);
  addCitations(p, at, turnId, citations);
  // Ci2 (2026-12-24): `cited` counts what the answer cited, not what its
  // turn was shown; every row used to count.
  const cited = citations.filter((cite) => !isRetrieved(cite)).length;
  closeTurn(p, p.main, at, "done", usageOfTurn(p, result, cited));
  patchFromReply(p, at, result);
  settlePlan(p, at, result);
}

function planFailureHint(error: Rec): string {
  const data = rec(error.data);
  const detail = [text(data.code), text(data.stage)].filter(Boolean).join(" / ");
  const uncertain = "Plan state is uncertain after this failure. Reload the session before another plan decision; do not retry from the old plan card.";
  const recovery = detail ? `Server detail: ${detail}. ${uncertain}` : uncertain;
  return [text(error.hint), recovery].filter(Boolean).join("\n");
}

/** A turn method answered `ok: false`: the model call, the quota or the
 * session store refused. The bridge is alive, so this is never `bridge_exit`. */
export function turnFailed(p: Projection, at: number, error: Rec): void {
  const memory = planMemory(p);
  const planFailed = isExecution(memory.action);
  if (planFailed) memory.executionFailed = true;
  if (p.stopped) {
    p.stopped = false;
    settlePlan(p, at, {});
    return;
  }
  mainTurn(p, at);
  const message = text(error.message) || "the request failed";
  const hint = planFailed ? planFailureHint(error) : text(error.hint);
  addError(p, p.main, at, classifyError(error), firstLine(message), hint);
  closeTurn(p, p.main, at, "failed", usageOfTurn(p, {}, 0));
  settlePlan(p, at, {});
}
