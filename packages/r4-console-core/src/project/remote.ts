/**
 * A remote (frontend-venue) session's turn, Asks and approvals (ADR-046 A2,
 * ADR-099 D-8; shell2 parity 2026-12-04, gaps C1–C3).
 *
 * The turn does not stream on this wire. `send_message` answers at once
 * with `{remote: true, queued: true}`: the turn rides the server queue to
 * the sandbox worker. The console then polls:
 *
 * - `session.venue_sync` → `{adopted, runtime: {phase, partial,
 *   tool_activity, detail}, venue_state, state}`: the partial text grows,
 *   tool activity lines come, and the turn ends once the journal grew by
 *   the user and the assistant row (or the worker failed, or the runtime
 *   ended). The rules are those of the classic watcher
 *   (`src/lib/venue-runtime.ts` `evaluateRemoteSync`).
 * - `session.venue_questions` → `{questions}`: each pending one is an
 *   open question Ask `question:remote:<id>`, answered with
 *   `session.venue_answer {question_id, answer}`.
 * - `session.venue_approvals` → `{approvals}`: each pending one is an
 *   approval Ask `approval:remote:<id>`, answered with
 *   `session.venue_decide {approval_id, decision}`.
 *
 * A remote Ask has no block: the worker, not a turn of this console, asks
 * it, and it may be open while no turn runs here (a question raised while
 * this client was away). A listed Ask that a later read no longer lists
 * was answered elsewhere: it expires.
 */

import { type Rec, isRecord } from "../view/fields";
import { type Projection, emit, own, rec, syncRunState, text } from "./state";
import { addError, addNotice, appendText, closeTurn, endText, openTurn, takeUser } from "./turn";

export const REMOTE_QUESTION = "question:remote:";
export const REMOTE_APPROVAL = "approval:remote:";

/** What the watch of one remote turn remembers between two syncs. */
interface RemoteTurn {
  /** Journal size when the turn was queued. */
  baseTotal: number;
  /** The partial text already shown. */
  shown: string;
  adopted: boolean;
  /** Tool activity lines already shown. */
  activity: number;
}

type RemoteProjection = Projection & { remote?: RemoteTurn | null };

const BUSY_PHASES: ReadonlySet<string> = new Set(["running", "awaiting_approval", "awaiting_user"]);
const ENDED_STATES: ReadonlySet<string> = new Set(["stopped", "failed"]);
const LEFT_TEXT = "stopped watching — the remote turn continues on the server (/venue to check)";

function remoteOf(p: Projection): RemoteTurn | null {
  return (p as RemoteProjection).remote ?? null;
}

function setRemote(p: Projection, turn: RemoteTurn | null): void {
  (p as RemoteProjection).remote = turn;
}

/** A snapshot replaced the session: no turn of it is watched any more. */
export function forgetRemote(p: Projection): void {
  setRemote(p, null);
}

/** A remote turn of this session is open and watched. */
export function remoteTurnOpen(p: Projection): boolean {
  return remoteOf(p) !== null && p.main.turnId !== null;
}

/** The `send_message` answer of a frontend-venue session. */
export function isQueuedRemote(result: Rec): boolean {
  return result.remote === true && result.queued === true;
}

function journalTotal(state: Rec): number {
  if (typeof state.total_messages === "number") return state.total_messages;
  return Array.isArray(state.messages) ? state.messages.length : 0;
}

/** The turn was queued: it opens now with the user's line and stays open
 * until a sync says it ended. */
export function remoteQueued(p: Projection, at: number, result: Rec): void {
  if (p.main.turnId === null) openTurn(p, p.main, at, "", takeUser(p, p.main));
  setRemote(p, { baseTotal: journalTotal(rec(result.state)), shown: "", adopted: false, activity: 0 });
  addNotice(p, p.main, at, "queued to the remote session");
}

function showPartial(p: Projection, at: number, turn: RemoteTurn, phase: string, partial: string): void {
  if (phase !== "running" || partial === "" || partial === turn.shown) return;
  if (partial.startsWith(turn.shown)) appendText(p, p.main, at, partial.slice(turn.shown.length));
  else {
    endText(p, p.main, at);
    appendText(p, p.main, at, partial);
  }
  turn.shown = partial;
}

function showActivity(p: Projection, at: number, turn: RemoteTurn, lines: unknown): void {
  const all = Array.isArray(lines) ? lines.filter((line): line is string => typeof line === "string" && line !== "") : [];
  for (const line of all.slice(turn.activity)) addNotice(p, p.main, at, `⚙ ${line}`);
  turn.activity = Math.max(turn.activity, all.length);
}

/** "" while the turn runs; else how it ended: `done` or the failure text. */
function endOf(turn: RemoteTurn, phase: string, result: Rec): string {
  const detail = text(rec(result.runtime).detail);
  if (BUSY_PHASES.has(phase)) return "";
  if (phase === "error" || phase === "exited") return detail || "the sandbox reported an error";
  const venueState = text(result.venue_state);
  if (ENDED_STATES.has(venueState)) return `remote runtime ${venueState} before the turn finished`;
  return turn.adopted && journalTotal(rec(result.state)) >= turn.baseTotal + 2 ? "done" : "";
}

function newestAssistant(state: Rec): string {
  const rows = Array.isArray(state.messages) ? state.messages.filter(isRecord) : [];
  return text(rows.findLast((row) => row.role === "assistant")?.content);
}

function finish(p: Projection, at: number, turn: RemoteTurn, end: string, result: Rec): void {
  setRemote(p, null);
  if (end !== "done") {
    addError(p, p.main, at, { kind: "tool" }, `remote turn failed: ${end}`);
    closeTurn(p, p.main, at, "failed");
    return;
  }
  const final = newestAssistant(rec(result.state));
  if (final.startsWith(turn.shown)) appendText(p, p.main, at, final.slice(turn.shown.length));
  else if (final !== "") {
    endText(p, p.main, at);
    appendText(p, p.main, at, final);
  }
  closeTurn(p, p.main, at, "done");
}

/** `session.venue_sync`: nothing unless a remote turn is watched. */
export function venueSync(p: Projection, at: number, result: Rec): void {
  const turn = remoteOf(p);
  if (turn === null || p.main.turnId === null) return;
  turn.adopted ||= result.adopted === true;
  const runtime = rec(result.runtime);
  const phase = text(runtime.phase);
  showPartial(p, at, turn, phase, text(runtime.partial));
  showActivity(p, at, turn, runtime.tool_activity);
  const end = endOf(turn, phase, result);
  if (end !== "") finish(p, at, turn, end, result);
}

/** The user stopped watching (Esc Esc): the turn goes on on the server, so
 * this console closes its own view of it. */
export function remoteLeft(p: Projection, at: number): void {
  if (!remoteTurnOpen(p)) return;
  setRemote(p, null);
  addNotice(p, p.main, at, LEFT_TEXT);
  closeTurn(p, p.main, at, "stopped");
}

// ── remote Asks ─────────────────────────────────────────────────────────────

function pendingRows(list: unknown, idKey: string, sid: string): Rec[] {
  const rows = Array.isArray(list) ? list.filter(isRecord) : [];
  return rows.filter((row) => {
    const status = row.status;
    const session = text(row.session_id);
    return text(row[idKey]) !== "" && (status === undefined || status === "pending") && (session === "" || session === sid);
  });
}

function openRemoteAsk(p: Projection, at: number, ask: Rec): void {
  const id = text(ask.id);
  if (own(p.asks, id)) return;
  emit(p, at, "ask.open", { ask });
  p.asks[id] = { blockId: null, own: false };
}

/** An Ask of `prefix` the newest read no longer lists was answered elsewhere. */
function expireUnlisted(p: Projection, at: number, prefix: string, listed: ReadonlySet<string>): void {
  for (const askId of Object.keys(p.asks)) {
    if (!askId.startsWith(prefix) || listed.has(askId)) continue;
    delete p.asks[askId];
    emit(p, at, "ask.resolve", { askId, state: "expired" });
  }
}

function questionAsk(row: Rec): Rec {
  const options = Array.isArray(row.options) ? row.options.filter((one): one is string => typeof one === "string" && one.trim() !== "") : [];
  return {
    id: `${REMOTE_QUESTION}${text(row.question_id)}`,
    kind: "question",
    prompt: text(row.question) || "the remote worker asks a question",
    options: options.map((label) => ({ id: label, label })),
    allowNote: false,
  };
}

const DECISIONS = [
  { id: "once", label: "Yes, once" },
  { id: "always", label: "Yes, always for this tool in this session" },
  { id: "reject", label: "No" },
];

function approvalAsk(row: Rec): Rec {
  const action = rec(row.action);
  const tool = text(action.tool) || "tool";
  const description = text(action.description);
  const fenced = action.fenced === true;
  const ask: Rec = {
    id: `${REMOTE_APPROVAL}${text(row.approval_id)}`,
    kind: "approval",
    prompt: description || `remote tool approval: ${tool}`,
    // A fenced call is a per-call decision (venue-bridge.ts remoteApprovalCard).
    options: fenced ? DECISIONS.filter((one) => one.id !== "always") : DECISIONS,
    allowNote: false,
    // 2026-12-25: the row carries no arguments; what the worker wants to run
    // is in the description, whole, so that the card can page it.
    preview: description || tool,
  };
  if (fenced) ask.reason = text(action.fence_reason) || "a fence on this call's arguments";
  return ask;
}

function syncAsks(p: Projection, at: number, prefix: string, asks: readonly Rec[]): void {
  for (const ask of asks) openRemoteAsk(p, at, ask);
  expireUnlisted(p, at, prefix, new Set(asks.map((ask) => text(ask.id))));
  syncRunState(p, at);
}

/** `session.venue_questions`. */
export function venueQuestions(p: Projection, at: number, result: Rec): void {
  const rows = pendingRows(result.questions, "question_id", p.sid ?? "");
  syncAsks(p, at, REMOTE_QUESTION, rows.map(questionAsk));
}

/** `session.venue_approvals`. */
export function venueApprovals(p: Projection, at: number, result: Rec): void {
  const rows = pendingRows(result.approvals, "approval_id", p.sid ?? "");
  syncAsks(p, at, REMOTE_APPROVAL, rows.map(approvalAsk));
}

function resolveRemote(p: Projection, at: number, askId: string, answer: string): void {
  if (!own(p.asks, askId)) return;
  delete p.asks[askId];
  emit(p, at, "ask.resolve", { askId, answer });
  syncRunState(p, at);
}

/** The console's `session.venue_answer` request answers the question. A
 * failed answer leaves it pending: the next read opens it again. */
export function venueAnswer(p: Projection, at: number, line: Rec): void {
  const params = rec(line.params);
  resolveRemote(p, at, `${REMOTE_QUESTION}${text(params.question_id)}`, text(params.answer));
}

/** The console's `session.venue_decide` request. */
export function venueDecide(p: Projection, at: number, line: Rec): void {
  const params = rec(line.params);
  resolveRemote(p, at, `${REMOTE_APPROVAL}${text(params.approval_id)}`, text(params.decision));
}
