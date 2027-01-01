/**
 * Fixture companion bridge for the pty-live offline journeys (plan H-9).
 *
 * Speaks the JSONL wire of `r4.companion.ui.bridge_server` (requests
 * `{id, method, params}` → `{id, ok, result}`; one-way lines `{event}`,
 * `{approval_request}`, control envelopes `{type, payload}`) from canned
 * replies: no Python, no r4, no network, no model. The TUI under test runs
 * in its normal CLI mode (not R4_TUI_BACKEND=offline), so the real chat
 * rail, approval/plan cards, tab bridges and remote watcher all run — only
 * the far end of the pipe is scripted.
 *
 * Launched by the `python` shim that fixture.ts writes (`-m
 * r4.companion.ui.bridge_server`). Every chat tab spawns its own copy, as
 * every tab spawns its own real bridge.
 */

import { appendFileSync } from "node:fs";
import { emitCost, runRichStep, type StepHost } from "./rich-steps";
import { scriptFor, slashReply, type SlashLine, type TurnScript, type TurnStep } from "./turns";
import { emit, emitEvent, noteInbound, nowIso, SESSION_ID, sleep, WORKSPACE_ROOT } from "./wire-out";
import { PAGES, pageHandlers } from "./pages";
import { snapshotIdentity } from "./ux-shell2-identity";
import { sessionJobHandlers } from "./ux-shell2-session-job";
import { RESEARCH, RESEARCH_PROJECT, researchHandlers } from "./research";
import { RUN_HANDLERS, runsDetail } from "./runs";
import { pageMoreHandlers } from "./pages-parity";
import { knowledgeHandlers } from "./knowledge";
import { richDetail, richPackage, WORK_HANDLERS } from "./work";
import { TEAMS_HANDLERS } from "./teams";
import { servingExtra } from "./serving";
import {
  INVENTORY,
  inventoryHandlers,
  inventoryProject,
  inventoryWorkflowDetail,
  releaseInventoryAlpha,
  selectInventoryProject,
} from "./inventory";
import type {
  RpcResult,
  SandboxState,
  SnapshotMessage,
  SnapshotSession,
  VenueRuntime,
  WebAccessChoice,
} from "../../../src/bridge/rpc-types.gen";

type Json = Record<string, unknown>;

interface Message {
  role: "user" | "assistant";
  content: string;
  turn_id?: string;
}

/** session.metadata.plan_mode_state (session.py): a plan under revision
 * (keep_planning) stays pending but is not awaiting a card answer. */
interface PlanState {
  pending: string;
  revising: boolean;
  execution?: TurnScript["planExecution"];
}

/** A queued remote turn the fake worker answers over three venue_sync polls. */
interface RemoteTurn {
  polls: number;
  reply: string;
  userText: string;
}

/**
 * R4_PTY_FIXTURE_VENUE=frontend: the session is a frontend-venue session
 * with a running remote runtime (ADR-046 A2) — every send_message rides the
 * queue to the "worker", as bridge_server._send_remote does; rewind refuses.
 */
const FRONTEND = process.env.R4_PTY_FIXTURE_VENUE === "frontend";

/**
 * R4_PTY_FIXTURE_WEB=ask: the session carries `web_access` (ADR-099 D-2)
 * and opens without a choice, as a fresh real bridge does; the console asks.
 * Unset: the snapshot has no `web_access` key (a bridge before RS-1), so the
 * other journeys never meet the question.
 */
const WEB = process.env.R4_PTY_FIXTURE_WEB === "ask";

/**
 * R4_PTY_FIXTURE_SANDBOX=off: the session carries `sandbox` (ADR-101) and
 * opens with it off and a working bwrap, as a fresh real local bridge does;
 * session.sandbox_get / session.sandbox_set answer like sandbox_bridge.py.
 * Unset: no `sandbox` key (a bridge before ADR-101), so the other journeys
 * never meet the notice or the chip.
 */
const SANDBOX = process.env.R4_PTY_FIXTURE_SANDBOX === "off";
const SANDBOX_NOTICE_OFF =
  "Sandbox off: shell, Python and MCP servers run with your full permissions. " +
  "Turn it on with /sandbox on (this session) or r4 --sandbox on (at launch).";

/**
 * R4_PTY_FIXTURE_ASK=remote (with the frontend venue): the remote worker is
 * waiting on an ask_user question when the session opens (ADR-099 D-8);
 * session.venue_questions lists it and session.venue_answer closes it.
 */
const REMOTE_ASK = FRONTEND && process.env.R4_PTY_FIXTURE_ASK === "remote";

/**
 * R4_PTY_FIXTURE_ASK=remote-approval (with the frontend venue): the remote
 * worker waits on a tool approval when the session opens (venue_runtime
 * phase awaiting_approval); session.venue_approvals lists it and
 * session.venue_decide {approval_id, decision} closes it (2026-12-04, C3).
 */
const REMOTE_APPROVAL = FRONTEND && process.env.R4_PTY_FIXTURE_ASK === "remote-approval";
const remoteApproval = {
  approval_id: "a-fx-1",
  session_id: "",
  status: REMOTE_APPROVAL ? "pending" : "approved",
  action: { tool: "fx_remote_write", description: "write results/remote.csv on the remote worker", fenced: false },
  decision: "",
};

/**
 * R4_PTY_FIXTURE_AUTH=none: the config carries `credential: "none"`, as a
 * bridge with no login does; unset, an api-key profile (2026-12-04, CN5:
 * before, every fixture session was signed out, which shell2 now shows).
 */
const CREDENTIAL = process.env.R4_PTY_FIXTURE_AUTH === "none" ? "none" : "api-key";

/**
 * The frontend venue row's state (SH-V1, D-09): session.venue_pause /
 * session.venue_resume move it as FrontendVenueService.pause / resume do —
 * pause is idempotent, resume only from paused (else a typed conflict).
 */
let venueRowState: "running" | "paused" = "running";
const remoteQuestion = {
  question_id: "q-fx-1",
  session_id: "",
  question: "Which fixture dataset should the remote worker use?",
  options: ["dataset A", "dataset B"],
  status: REMOTE_ASK ? "pending" : "answered",
  answer: "",
};
const UNCHOSEN: WebAccessChoice = { mode: "", domains: [], chosen_at: "", source: "" };

const PROTOCOL = 1;
const BOOT_NAME = "fixture session";

const session = {
  id: SESSION_ID,
  name: BOOT_NAME,
  messages: [] as Message[],
  turnSeq: 0,
  mode: "chat" as "chat" | "plan" | "autopilot",
  permission: "auto_safe" as SnapshotSession["permission_mode"],
  plan: null as PlanState | null,
  queue: [] as string[],
  remote: null as RemoteTurn | null,
  remoteSeq: 0,
  web: { ...UNCHOSEN } as WebAccessChoice,
  sandboxMode: "off" as "off" | "on",
  sandboxSource: "default_off",
  effort: null as string | null,
};

/** sandbox_bridge.sandbox_state of the fixture's local session. */
function sandboxState(): SandboxState {
  const on = session.sandboxMode === "on";
  const tmp = `/tmp/r4-sandbox-fixture/s-${process.pid}/tmp`;
  return {
    mode: session.sandboxMode,
    source: session.sandboxSource,
    backend: "bwrap",
    available: true,
    reason: "",
    tmp_dir: on ? tmp : "",
    write_roots: on ? [process.cwd(), tmp] : [],
    network: on ? "isolated (web: off)" : "host",
    notice: on ? "" : SANDBOX_NOTICE_OFF,
    mcp_error: "",
    detail: ["Writes: only the workspace, a per-session temp directory and your extra_write_paths."],
  };
}

/** session.sandbox_set {mode, default?} (sandbox_bridge.session_sandbox_set). */
function sandboxSet(params: Json): RpcResult<"session.sandbox_set"> {
  const mode = String(params.mode ?? "");
  if (mode !== "on" && mode !== "off") throw new Error(`sandbox.refused: not on or off: ${mode}`);
  session.sandboxMode = mode;
  session.sandboxSource = "slash";
  return { sandbox: sandboxState(), restarted_mcp: [], still_running: [], mcp_error: "", state: snapshot() as never };
}

/** session.web_access_set / initialize's web_access (web_access_bridge.py). */
const WEB_MODES = new Set(["none", "allowlist", "public"]);

function webMode(params: Json): WebAccessChoice["mode"] {
  const raw = params.mode === "off" ? "none" : String(params.mode ?? "");
  if (!WEB_MODES.has(raw)) throw new Error(`web_access.invalid: unknown web access ${raw}`);
  return raw as WebAccessChoice["mode"];
}

function setWeb(params: Json): WebAccessChoice {
  const mode = webMode(params);
  const domains = mode === "allowlist" && Array.isArray(params.domains) ? params.domains.map(String) : [];
  if (mode === "allowlist" && domains.length === 0) {
    throw new Error("web_access.invalid: allowlist web access needs at least one domain");
  }
  session.web = { mode, domains, chosen_at: new Date().toISOString(), source: "prompt" };
  return session.web;
}

let initialized = false;
let newSessionSeq = 0;
/** Sessions a new session set aside: list_sessions lists them. */
const setAside: Json[] = [];

/** bridge_server.initialize without session_id on a bridge that already
 * has a session: the old one is parked and a new, empty one starts
 * (2026-12-04, C4; before, the fixture answered the same session). */
function startNewSession(): void {
  parked.set(session.id, { name: session.name, messages: session.messages, mode: session.mode, permission: session.permission, plan: session.plan });
  setAside.push({ id: session.id, name: session.name, model: "fixture-model", created_at: FIXTURE_STARTED, updated_at: nowIso(), venue: "local", state: "ongoing", sync: "local-only" });
  newSessionSeq += 1;
  session.id = `${SESSION_ID}-n${newSessionSeq}`;
  session.name = "";
  session.messages = [];
  session.mode = "chat";
  session.permission = permissionFor("chat");
  session.plan = null;
  session.queue = [];
  session.remote = null;
  session.web = { ...UNCHOSEN };
}

function initialize(params: Json): unknown {
  if (initialized && !params.session_id) startNewSession();
  initialized = true;
  const web = params.web_access as Json | undefined;
  if (WEB && web && web.mode) setWeb(web);
  return { ...snapshot(), bridge_protocol: PROTOCOL, source: null, workspace_root: WORKSPACE_ROOT };
}

/** Pending server-initiated questions (approval_request id → resolver). */
const approvals = new Map<string, (decision: string) => void>();
let cancelTurn: (() => void) | null = null;

/** Pending ask_user questions (ask_user_request id → resolver). */
const questions = new Map<string, (answer: string) => void>();
let askUserSeq = 0;

function remotePhase(): string {
  if (remoteQuestion.status === "pending") return "awaiting_user";
  if (remoteApproval.status === "pending") return "awaiting_approval";
  return session.remote ? "running" : "idle";
}

/** _venue_runtime_projection of a running runtime (frontend sessions only). */
function venueRuntime(): VenueRuntime | null {
  if (!FRONTEND) return null;
  const phase = remotePhase();
  return { state: venueRowState, reason: "", lease_expires_at: null, source_names: [], default_source: "", web_policy: "", phase };
}

/** bridge_server's session.venue_status / _venue_pause_verb answer. */
function venueRowAnswer(): RpcResult<"session.venue_status"> {
  if (!FRONTEND) throw new Error("venue.not_found: no venue runtime for this session");
  return { venue: { state: venueRowState, source_names: [], web_policy: "public", reason: "" }, lease_remaining_sec: 3600 };
}

function venuePause(): RpcResult<"session.venue_pause"> {
  if (FRONTEND) venueRowState = "paused";
  return venueRowAnswer();
}

function venueResume(): RpcResult<"session.venue_resume"> {
  if (FRONTEND && venueRowState !== "paused") {
    throw new Error("venue.conflict: cannot resume from state '" + venueRowState + "'");
  }
  if (FRONTEND) venueRowState = "running";
  return venueRowAnswer();
}

/** The snapshot's session block, typed by the bridge contract (rpc-types.gen.ts). */
function sessionBlock(): SnapshotSession {
  return {
    id: session.id,
    name: session.name,
    created_at: FIXTURE_STARTED,
    updated_at: FIXTURE_STARTED,
    model: "fixture-model",
    profile_default: "",
    trust_source: "",
    write_requires_plan: false,
    workflow_armed: false,
    knowledge_acquisition: { mode: "open", graphs: [] },
    model_provisioned: true,
    needs_model_selection: false,
    permission_mode: session.permission,
    interaction_mode: session.mode,
    plan_awaiting_confirmation: Boolean(session.plan && !session.plan.revising),
    plan_pending_request: session.plan?.pending ?? "",
    chat_queue: [...session.queue],
    venue: FRONTEND ? "frontend" : "local",
    venue_runtime: venueRuntime(),
    ...(WEB ? { web_access: { ...session.web } } : {}),
    ...(SANDBOX ? { sandbox: sandboxState() } : {}),
    reasoning_effort: session.effort ?? "",
  };
}

const FIXTURE_EFFORTS = ["low", "high"];

/** effort_bridge.set_reasoning_effort for a model whose catalog lists two levels. */
function setReasoningEffort(params: Json): RpcResult<"set_reasoning_effort"> {
  const read = !("effort" in params);
  const word = String(params.effort ?? "");
  if (!read && !["default", "unset", ...FIXTURE_EFFORTS].includes(word)) {
    throw new Error(`fixture-model accepts reasoning effort ${FIXTURE_EFFORTS.join(", ")}; not '${word}'.`);
  }
  if (!read) session.effort = word === "unset" ? null : word === "default" ? "" : word;
  const whose = session.effort === null ? "nothing set for this session" : "this session";
  return {
    effort: session.effort ?? "",
    asked: session.effort,
    model: "fixture-model",
    message: `effort: ${session.effort || "none sent"} to fixture-model (${whose})`,
    ...(read ? { levels: FIXTURE_EFFORTS, levels_listed: true } : {}),
    state: snapshot(),
  };
}

const FIXTURE_STARTED = nowIso();

/** _message_to_dict: the ADR-057 turn id rides metadata, as on the real bridge.
 * No timestamp is recorded here; "" makes the TUI stamp the row on arrival. */
function messageRow(m: Message): SnapshotMessage {
  return { role: m.role, content: m.content, timestamp: "", metadata: m.turn_id ? { turn_id: m.turn_id } : {} };
}

const EMPTY_USAGE: RpcResult<"get_state">["usage"] = {
  summary: {
    llm_calls: 0,
    compaction_calls: 0,
    subagent_calls: 0,
    prompt_tokens: 0,
    completion_tokens: 0,
    total_tokens: 0,
    estimated_calls: 0,
  },
  active_endpoints: [],
  budget: {
    node_hours_estimated: 0,
    active_endpoint_count: 0,
    nearest_expiry_seconds: null,
    warning_threshold_seconds: 0,
    block_threshold_seconds: 0,
  },
};

function fixtureProject(): string {
  if (RESEARCH) return RESEARCH_PROJECT;
  return INVENTORY ? inventoryProject() : "";
}

/** CompanionBridgeServer.snapshot, typed by the bridge contract. */
function snapshot(): RpcResult<"get_state"> {
  return {
    session: sessionBlock(),
    config: { profile: "fixture", gateway_url: "", project_id: fixtureProject(), source_name: "fixture", ...snapshotIdentity(CREDENTIAL) },
    total_messages: session.messages.length,
    message_window: 200,
    messages: session.messages.map(messageRow),
    skills: [],
    usage: EMPTY_USAGE,
    active_endpoints: [],
    progress: { orientation: null },
  };
}

/** Wait for the TUI's approval_response line for `id` (or a cancel). */
function awaitApproval(id: string): Promise<string> {
  return new Promise((resolve) => approvals.set(id, resolve));
}

let approvalSeq = 0;

/** bridge_server._on_tool_approval's legacy line: integer id, risk tier, lead agent (""). */
async function runApprovalStep(step: Extract<TurnStep, { approval: unknown }>): Promise<void> {
  approvalSeq += 1;
  const id = approvalSeq;
  emit({
    approval_request: {
      id,
      ...step.approval,
      agent: "",
      risk_tier: "risky",
      session_approval_allowed: true,
      options: ["once", "always", "reject"],
    },
  });
  const decision = await awaitApproval(String(id));
  emitEvent("response_start");
  const rejected = decision === "reject" || decision === "no";
  emitEvent("response_chunk", rejected ? "Understood — the tool call was rejected. " : "Tool ran. ");
}

/** The pending-answer queues the rich step runners wait on (rich-steps.ts). */
const stepHost: StepHost = {
  askApproval: () => {
    approvalSeq += 1;
    return { id: approvalSeq, decision: awaitApproval(String(approvalSeq)) };
  },
  askUser: () => {
    askUserSeq += 1;
    const id = askUserSeq;
    return { id, answer: new Promise((resolve) => questions.set(String(id), resolve)) };
  },
};

async function runStep(step: TurnStep): Promise<void> {
  if ("wait" in step) return sleep(step.wait);
  if ("chunk" in step) return emitEvent("response_chunk", step.chunk);
  if ("round" in step) return emitEvent("response_start");
  if ("thinking" in step) return emitThinking(step.thinking);
  if ("approval" in step) return runApprovalStep(step);
  await runRichStep(step, stepHost, `t${session.turnSeq}`);
}

let thinkingSeq = 0;

/** Canonical control envelopes (control_schema.ThinkingDelta / ThinkingDone). */
function emitThinking(text: string | null): void {
  if (text === null) {
    emit({ type: "thinking_done", payload: { version: 1, session_id: session.id, summary_hint: "" } });
    return;
  }
  const seq = thinkingSeq++;
  emit({ type: "thinking_delta", payload: { version: 1, session_id: session.id, seq, text, partial: true } });
}

/** Run a turn's steps; resolves false when the TUI cancelled it. */
async function runSteps(steps: TurnStep[]): Promise<boolean> {
  let cancelled = false;
  const stop = new Promise<void>((resolve) => {
    cancelTurn = () => {
      cancelled = true;
      resolve();
    };
  });
  const play = (async () => {
    for (const step of steps) {
      if (cancelled) return;
      await runStep(step);
    }
  })();
  await Promise.race([play, stop]);
  cancelTurn = null;
  // The real bridge acknowledges a cancelled turn with this line.
  if (cancelled) emit({ turn_stopped: { ok: true } });
  return !cancelled;
}

function priorUserTurns(): number {
  return session.messages.filter((m) => m.role === "user").length;
}

function openTurn(text: string): string {
  session.turnSeq += 1;
  const turnId = `t${session.turnSeq}`;
  session.messages.push({ role: "user", content: text, turn_id: turnId });
  emitEvent("turn_opened", "", { turn_id: turnId });
  return turnId;
}

/** The reply text a script ends with ({prior} = earlier user turns this session). */
function replyText(script: TurnScript, priorTurns: number): string {
  return script.reply.replace("{prior}", String(priorTurns));
}

/** A plan reply leaves the session awaiting the card — in plan mode only (session.py). */
function notePlan(script: TurnScript, text: string): void {
  if (script.plan && session.mode === "plan") session.plan = { pending: text, revising: false, execution: script.planExecution };
}

/** A turn the model endpoint failed: the RPC answers `ok: false` with the
 * exception's class name, message and recovery hint. */
class TurnFailure extends Error {
  readonly errorType: string;
  readonly hint?: string;
  readonly data?: Json;

  constructor(fail: NonNullable<TurnScript["fail"]>, data?: Json) {
    super(fail.message);
    this.errorType = fail.type;
    this.hint = fail.hint;
    this.data = data;
  }
}

/** Play a script up to its reply; resolves false when the TUI cancelled it. */
async function playTurn(script: TurnScript): Promise<boolean> {
  for (const step of script.preamble ?? []) await runStep(step);
  emitEvent("response_start");
  const finished = await runSteps(script.steps);
  // The model call raised: bridge_server.send_message never reaches its
  // closing cost report, the RPC answers with the error.
  if (finished && script.fail) throw new TurnFailure(script.fail);
  emitCost();
  return finished;
}

/** The live label opened from the rich turn's citation Artifact (K1.4). */
function citationOpen(params: Json): RpcResult<"citation.open"> {
  const sid = String(params.sid ?? "").trim();
  if (sid !== "S1") throw new Error(`no passage labelled ${sid || "?"} in this session`);
  return {
    sid,
    title: "ak135 travel-time tables",
    artifact_id: "fx-artifact-ak135",
    source_id: "fx-source-ak135",
    text: "AK135-CITATION-BODY\nThe ak135 model supplies the reference travel times.\n",
    window: 1,
    chunks: [4, 5],
  };
}

/** The closing reply of a turn that ran to its end. */
function closeTurn(script: TurnScript, text: string, reply: string, turnId: string): RpcResult<"send_message"> {
  emitEvent("response_chunk", reply);
  session.messages.push({ role: "assistant", content: reply });
  notePlan(script, text);
  const result: RpcResult<"send_message"> = { response: reply, turn_id: turnId, state: snapshot() };
  if (script.citations) result.citations = script.citations;
  return result;
}

async function sendMessage(params: Json): Promise<RpcResult<"send_message">> {
  const text = String(params.text ?? "").trim();
  if (!text) throw new Error("message text is required");
  if (session.plan) session.plan.revising = false;
  const script = scriptFor(text);
  const reply = replyText(script, priorUserTurns());
  if (FRONTEND) return queueRemote(reply, text);
  const turnId = openTurn(text);
  const finished = await playTurn(script);
  if (!finished) return { response: "", cancelled: true, turn_id: turnId, state: snapshot() };
  return closeTurn(script, text, reply, turnId);
}

/** bridge_server._send_remote: the turn rides the server queue to the worker. */
function queueRemote(reply: string, text: string): RpcResult<"send_message"> {
  session.remote = { polls: 0, reply, userText: text };
  return { response: "", state: snapshot(), remote: true, queued: true, queue: [{ content: text, client_id: "tui" }] };
}

/** session_venue_sync: runtime (phase, partial, turn_seq, tool_activity) + snapshot. */
function venueSync(): RpcResult<"session.venue_sync"> {
  const remote = session.remote;
  const base = { adopted: false, venue_state: venueRowState, lease_remaining_sec: 3600, turn_seq: session.remoteSeq };
  if (!remote) return { ...base, runtime: { phase: "idle", turn_seq: session.remoteSeq }, state: snapshot() };
  remote.polls += 1;
  if (remote.polls < 3) {
    const partial = remote.reply.slice(0, Math.ceil((remote.reply.length * remote.polls) / 3));
    const runtime = { phase: "running", partial, tool_activity: ["fx_remote_probe(scope=fixture)"], turn_seq: session.remoteSeq + 1 };
    return { ...base, runtime, state: snapshot() };
  }
  // The worker finished: the journal row moved, the bridge adopts it.
  session.remoteSeq += 1;
  session.turnSeq += 1;
  session.messages.push({ role: "user", content: remote.userText, turn_id: `t${session.turnSeq}` });
  session.messages.push({ role: "assistant", content: remote.reply });
  session.remote = null;
  return { ...base, adopted: true, turn_seq: session.remoteSeq, runtime: { phase: "idle", turn_seq: session.remoteSeq }, state: snapshot() };
}

/** ADR-104 D-1: accepting a plan switches the mode (a → autopilot, m → chat). */
const PLAN_MODE: Record<string, "autopilot" | "chat"> = { execute_auto: "autopilot", execute_ask: "chat" };

/** agent_mode.permission_for: the permission derived from the mode. */
function permissionFor(mode: string): SnapshotSession["permission_mode"] {
  return mode === "autopilot" ? "trust" : "auto_safe";
}

/** Another owner replaced the plan but emitted no snapshot: only a later
 * load_session may make that fresh pending plan answerable. */
function planConflict(plan: PlanState, stage: "before_turn" | "after_turn"): TurnFailure {
  const conflict = plan.execution?.conflict;
  if (!conflict || conflict.stage !== stage) throw new Error(`no ${stage} conflict in this fixture recipe`);
  replacementPlans.set(listedId(1), { pending: plan.execution?.replacementPending ?? "fx plan owner B", revising: false });
  return new TurnFailure(
    { type: "SessionConflictError", message: conflict.message, hint: conflict.hint },
    { code: "session_conflict", stage, session_id: session.id, copy_id: "" },
  );
}

/** The prompt-scoped execution recipes use the real turn and tool shapes. */
async function executePlannedTurn(action: string, plan: PlanState): Promise<RpcResult<"confirm_plan">> {
  const mode = requestedPlanMode(action);
  session.mode = mode;
  session.permission = permissionFor(mode);
  session.plan = null;
  openTurn(plan.pending);
  emitEvent("response_start");
  if (plan.execution?.holdMs) await sleep(plan.execution.holdMs);
  if (plan.execution?.conflict?.stage === "after_turn") {
    await runStep({
      tool: { id: "call_plan_after", name: "shell_exec", args: { command: "printf PLAN-AFTER-TOOL-RAN" }, result: "PLAN-AFTER-TOOL-RAN" },
    });
    emitEvent("response_chunk", "PLAN-AFTER-EXECUTION-RAN");
    throw planConflict(plan, "after_turn");
  }
  const reply = `Executing the fixture plan (${action}): step 1 done, step 2 done.`;
  emitEvent("response_chunk", reply);
  session.messages.push({ role: "assistant", content: reply });
  return { response: reply, state: snapshot() };
}

function requestedPlanAction(params: Json): string {
  const action = String(params.action ?? "").trim().toLowerCase();
  if (!action) throw new Error("action is required");
  return action;
}

function requestedPlanMode(action: string): "autopilot" | "chat" {
  const mode = PLAN_MODE[action];
  if (!mode) throw new Error(`unknown plan action: ${action} (execute_auto|execute_ask|keep_planning)`);
  return mode;
}

/** confirm_plan (bridge_server + session.confirm_plan). */
async function confirmPlan(params: Json): Promise<RpcResult<"confirm_plan">> {
  const action = requestedPlanAction(params);
  if (!session.plan || session.mode !== "plan") throw new Error("no plan awaiting confirmation");
  if (action === "keep_planning") {
    session.plan.revising = true;
    return { response: "", state: snapshot() };
  }
  const mode = requestedPlanMode(action);
  const plan = session.plan;
  if (plan.execution?.conflict?.stage === "before_turn") throw planConflict(plan, "before_turn");
  if (plan.execution) return executePlannedTurn(action, plan);
  session.mode = mode;
  session.permission = permissionFor(mode);
  session.plan = null;
  emitEvent("response_start");
  const reply = `Executing the fixture plan (${action}): step 1 done, step 2 done.`;
  emitEvent("response_chunk", reply);
  session.messages.push({ role: "assistant", content: reply });
  return { response: reply, state: snapshot() };
}

const MODE_LINE: Record<string, string> = {
  plan: "mode → plan (read-only tools only; the first reply is a plan)",
  chat: "mode → chat",
  autopilot: "mode → autopilot",
};

/** command_bridge.set_mode's lines (ADR-104 D-1: one mode, permission derived). */
function setMode(target: string): SlashLine[] {
  if (target !== "plan" && target !== "chat" && target !== "autopilot") {
    return [{ kind: "error", text: `unknown mode: ${target}` }];
  }
  const lines: SlashLine[] = [];
  if (session.mode === "plan" && target !== "plan" && session.plan) {
    lines.push({ kind: "system", text: "pending plan cleared (left plan mode)" });
    session.plan = null;
  }
  session.mode = target;
  session.permission = permissionFor(target);
  return [...lines, { kind: "system", text: MODE_LINE[target]! }];
}

/** set_interaction_mode (ADR-104): {mode} → {mode, output, state}. */
function setInteractionMode(params: Json): RpcResult<"set_interaction_mode"> {
  const target = String(params.mode ?? "").trim().toLowerCase();
  const output = setMode(target);
  if (output.some((line) => line.kind === "error")) throw new Error(`unknown mode: ${target}`);
  return { mode: session.mode, output, state: snapshot() };
}

function dispatchSlash(params: Json): RpcResult<"dispatch_slash_command"> {
  const command = String(params.command ?? "").trim();
  if (!command.startsWith("/")) throw new Error("slash command must start with '/'");
  const [name = "", ...rest] = command.split(/\s+/);
  if (name === "/clear" || name === "/new") {
    session.messages = [];
    return { ...slashResult(true, []), cleared: true };
  }
  if (name === "/mode" && rest[0]) return slashResult(true, setMode(rest[0]));
  const reply = slashReply(command);
  return slashResult(reply.handled, reply.output);
}

/** The full dispatch_slash_command result shape (bridge_server.py). */
function slashResult(handled: boolean, output: SlashLine[]): RpcResult<"dispatch_slash_command"> {
  return {
    handled,
    cleared: false,
    output,
    state: snapshot(),
    dashboard: null,
    follow_up_messages: [],
    dropped_turn_ids: [],
  };
}

/** session_truncate: cut at the user turn `turn_id` names. */
function truncate(params: Json): RpcResult<"session.truncate"> {
  const turnId = String(params.turn_id ?? "").trim();
  if (!turnId) throw new Error("turn_id is required");
  if (FRONTEND) throw new Error("venue.remote: rewind cannot cut a remote session's context — fork the session to run locally");
  const at = session.messages.findIndex((m) => m.role === "user" && m.turn_id === turnId);
  if (at < 0) throw new Error(`rewind.desync: turn ${turnId} is not in the session history (compacted or retried) — nothing was cut`);
  const removed = session.messages.length - at;
  session.messages = session.messages.slice(0, at);
  return { ok: true, removed, messages: at, state: snapshot() };
}

/** Session-local queue verbs (session_queue_append / _pop / _clear). */
function queueAppend(params: Json): RpcResult<"session.queue_append"> {
  const content = String(params.content ?? "").trim();
  if (!content) return { ok: false, queue: [...session.queue] };
  session.queue.push(content);
  return { ok: true, queue: [...session.queue] };
}

function queuePop(): RpcResult<"session.queue_pop"> {
  const content = session.queue.shift() ?? null;
  return { content, remaining: session.queue.length };
}

function queueClear(): RpcResult<"session.queue_clear"> {
  const cleared = session.queue.length;
  session.queue = [];
  return { ok: true, cleared };
}

/** list_slash_commands rows for the companion-only commands slashReply answers (registry text). */
const SLASH_CATALOG = [
  {
    name: "effort",
    help: "Show or set the model's reasoning effort: /effort [LEVEL|default|unset]",
    category: "model",
    takesArgs: true,
  },
  { name: "export", help: "Preview markdown or save: /export [path.md]", category: "export", takesArgs: true },
  {
    name: "artifact",
    help: "A2L artifact list/show/lineage/derive/status",
    category: "data",
    takesArgs: true,
    subcommands: ["list", "show", "lineage", "derive", "status"],
  },
];

/** No UMRS behind the fixture: the server-side lanes fail as an unreachable journal does. */
const noServer = (verb: string) => () => {
  throw new Error(`${verb}: UMRS journal unreachable (pty fixture has no backend)`);
};

const listedId = (i: number): string => `fxsess${String(i).padStart(2, "0")}-0000-0000-0000-000000000000`;

/** Names given by session.rename, by session id. */
const renamed = new Map<string, string>();

interface ParkedSession {
  name: string;
  messages: Message[];
  mode: "chat" | "plan" | "autopilot";
  permission: SnapshotSession["permission_mode"];
  plan: PlanState | null;
}

/** The sessions this bridge left by load_session, with every plan/mode field. */
const parked = new Map<string, ParkedSession>();
/** A different owner supplied these through a fresh snapshot, not session A. */
const replacementPlans = new Map<string, PlanState>();

/** A listed session never opened here: its complete independent snapshot. */
function listedSession(id: string): ParkedSession | undefined {
  const row = fixtureSessions().find((one) => one.id === id);
  if (!row) return undefined;
  const history = `FIXTURE-HISTORY of ${id.slice(0, 8)}`;
  const plan = replacementPlans.get(id) ?? null;
  const mode = plan ? "plan" : "chat";
  return {
    name: String(row.name),
    messages: [{ role: "user", content: "what was this about?" }, { role: "assistant", content: history }],
    mode,
    permission: permissionFor(mode),
    plan,
  };
}

/** load_session (bridge_server.load_session): the session on screen is
 * parked, the asked one becomes the session; the reply is its snapshot. A
 * session that is neither parked nor listed is not found. */
function loadSession(params: Json): RpcResult<"load_session"> {
  const id = String(params.session_id ?? "");
  if (id === session.id) return { ...snapshot(), notice: null };
  const next = parked.get(id) ?? listedSession(id);
  if (!next) throw new Error(`session not found: ${id}`);
  parked.set(session.id, { name: session.name, messages: session.messages, mode: session.mode, permission: session.permission, plan: session.plan });
  session.id = id;
  session.name = renamed.get(id) ?? next.name;
  session.messages = next.messages;
  session.mode = next.mode;
  session.permission = next.permission;
  session.plan = next.plan;
  return { ...snapshot(), notice: null };
}

/** session.rename {session_id, name} → the stored name. */
function renameSession(params: Json): RpcResult<"session.rename"> {
  const id = String(params.session_id ?? "");
  const name = String(params.name ?? "").trim();
  if (name === "") throw new Error("session.rename: the name is empty");
  renamed.set(id, name);
  if (id === session.id) session.name = name;
  const kept = parked.get(id);
  if (kept) kept.name = name;
  return { session_id: id, name };
}

/** R4_PTY_FIXTURE_SESSIONS=<n>: the /sessions listing holds n canned rows
 * (bridge_server list_sessions row shape: store row + sync badge). */
function fixtureSessions(): Json[] {
  const n = Number(process.env.R4_PTY_FIXTURE_SESSIONS ?? 0);
  return Array.from({ length: Number.isFinite(n) ? n : 0 }, (_, i) => ({
    id: listedId(i),
    name: renamed.get(listedId(i)) ?? `fixture session ${i} with a deliberately long descriptive name for the pane`,
    model: "fixture-model",
    created_at: "2026-10-21T10:00:00",
    // Relative to now, half an hour off the hour: `3h ago` holds still in a golden.
    updated_at: new Date(Date.now() - (i + 1) * 3 * 3_600_000 - 1_800_000).toISOString(),
    venue: i % 2 ? "frontend" : "local",
    state: i % 3 ? "completed" : "ongoing",
    sync: i % 2 ? "mirrored" : "local-only",
  }));
}

/** One canned UMRS workflow execution (wave 72, 2026-10-24): `workflow.detail`
 * answers `{execution: record}` (bridge_server.workflow_detail) for this id
 * only; any other id fails as UMRS's not-found does. */
const FX_EXECUTION_ID = "fxwf-run-0001";
const FX_WORKFLOW = "fx-pipeline";

function workflowDetail(params: Json): RpcResult<"workflow.detail"> {
  const inventory = INVENTORY ? inventoryWorkflowDetail(params) : null;
  if (inventory) return inventory;
  const rich = richDetail(params);
  if (rich) return rich;
  // R4_PTY_FIXTURE_RUNS=1 only (lane runs, 2026-12-24; runs.ts): the richer
  // record of this run, a run at a manual gate and a failed one.
  const runs = runsDetail(params);
  if (runs) return runs as RpcResult<"workflow.detail">;
  const id = String(params.execution_id ?? "");
  if (id !== FX_EXECUTION_ID) throw new Error(`workflow.not_found: execution ${id} not found`);
  return {
    execution: {
      execution_id: FX_EXECUTION_ID,
      workflow_name: FX_WORKFLOW,
      status: "running",
      started_at: 1761300000,
      steps: [
        // UMRS's own word for a finished step (workflow_runner.py set_step).
        { name: "fetch", status: "succeeded" },
        { name: "prep", status: "succeeded" },
        { name: "train", status: "running" },
      ],
      // R4_PTY_FIXTURE_SERVING=1 only (ADR-123 slice 5d/5e, serving.ts).
      ...servingExtra(),
    },
  };
}

/** `workflow.package` (UMRS GET /workflows/{name}/package, relayed): a
 * five-step definition with a branch, so the overlay draws a real DAG. */
function workflowPackage(params: Json): RpcResult<"workflow.package"> {
  const rich = richPackage(params);
  if (rich) return rich;
  if (String(params.workflow_name ?? "") !== FX_WORKFLOW) throw new Error("workflow.not_found");
  return {
    workflow_name: FX_WORKFLOW,
    steps: [
      { name: "fetch" },
      { name: "prep", depends_on: ["fetch"] },
      { name: "train", depends_on: ["prep"] },
      { name: "report", depends_on: ["prep"] },
      { name: "eval", depends_on: ["train"] },
    ],
  };
}

/** Empty-but-real answers of the panes' boot-time reads (bridge_server.py shapes). */
const EMPTY_READS: Record<string, (params: Json) => unknown> = {
  get_resources: () => ({ resources: { gpu: [], cpu: null, memory: null, slurm_jobs: [], hostname: "pty-fixture" } }),
  get_artifacts: () => ({ artifacts: [] }),
  get_science_loop: () => ({ trajectory: [], stats: {}, session_id: session.id }),
  get_knowledge: () => ({ stats: {}, patterns: [], lessons: [], session_id: session.id }),
  "circles.list": () => ({ circles: [], count: 0 }),
  "circles.create": () => ({ circle: {}, created: true }),
  "circles.member_add": () => ({ circle: {}, members: [] }),
  "circles.member_remove": () => ({ members: [], project_id: "", circle_id: "" }),
  get_session_changes: () => ({ changes: [] }),
  get_session_plan: () => ({ steps: [] }),
  trust_list: (): RpcResult<"trust_list"> => ({ rows: [], count: 0 }),
  list_sessions: () => ({ sessions: [...setAside.filter((row) => row.id !== session.id), ...fixtureSessions()], remote_available: false, remote_reason: "", sync_mode: "" }),
  list_skills: () => ({ skills: [] }),
  list_models: () => ({ models: [], current: "fixture-model" }),
  "session.venue_approvals": (): RpcResult<"session.venue_approvals"> => {
    const approvals = remoteApproval.status === "pending" ? [{ ...remoteApproval, session_id: session.id }] : [];
    return { approvals, count: approvals.length };
  },
  "session.venue_questions": (): RpcResult<"session.venue_questions"> => ({
    questions: remoteQuestion.status === "pending" ? [{ ...remoteQuestion, session_id: session.id }] : [],
  }),
};

/** session.venue_answer (bridge_server → POST …/questions/{qid}/answer). */
function venueAnswer(params: Json): RpcResult<"session.venue_answer"> {
  if (String(params.question_id ?? "") !== remoteQuestion.question_id) {
    throw new Error("venue.not_found: question not found");
  }
  if (remoteQuestion.status !== "pending") throw new Error("venue.question_closed: question q-fx-1 is answered");
  remoteQuestion.status = "answered";
  remoteQuestion.answer = String(params.answer ?? "");
  // What the worker does with it: the turn goes on and records the answer.
  session.messages.push({ role: "assistant", content: `remote worker got the answer: ${remoteQuestion.answer}` });
  return { question: { ...remoteQuestion, session_id: session.id } };
}

/** session.venue_decide (bridge_server → POST …/approvals/{aid}/decide). */
function venueDecide(params: Json): RpcResult<"session.venue_decide"> {
  if (String(params.approval_id ?? "") !== remoteApproval.approval_id) throw new Error("venue.not_found: approval not found");
  if (remoteApproval.status !== "pending") throw new Error("venue.approval_closed: approval a-fx-1 is decided");
  const decision = String(params.decision ?? "");
  remoteApproval.status = decision === "reject" ? "rejected" : "approved";
  remoteApproval.decision = decision;
  session.messages.push({ role: "assistant", content: `remote worker got the decision: ${decision}` });
  return { approval: { ...remoteApproval, session_id: session.id } };
}

const HANDLERS: Record<string, (params: Json) => unknown> = {
  ...EMPTY_READS,
  // Lane runs (2026-12-24): a run's traces, log, results, gate and stop.
  ...RUN_HANDLERS,
  ...WORK_HANDLERS,
  // 2026-12-24 (lane teams): R4_PTY_FIXTURE_TEAMS=1 only; empty otherwise.
  ...TEAMS_HANDLERS,
  ...inventoryHandlers(),
  initialize,
  "session.web_access_get": (): RpcResult<"session.web_access_get"> => ({
    web_access: { ...session.web },
    remembered: null,
    preset: false,
  }),
  "session.web_access_set": (params: Json): RpcResult<"session.web_access_set"> => ({ web_access: setWeb(params) }),
  ...(SANDBOX
    ? {
        "session.sandbox_get": (): RpcResult<"session.sandbox_get"> => ({ sandbox: sandboxState() }),
        "session.sandbox_set": sandboxSet,
      }
    : {}),
  send_message: sendMessage,
  load_session: loadSession,
  "session.rename": renameSession,
  confirm_plan: confirmPlan,
  "citation.open": citationOpen,
  dispatch_slash_command: dispatchSlash,
  set_interaction_mode: setInteractionMode,
  "workflow.detail": workflowDetail,
  "workflow.package": workflowPackage,
  list_slash_commands: () => ({ commands: SLASH_CATALOG }),
  "session.truncate": truncate,
  "session.venue_sync": venueSync,
  "session.venue_answer": venueAnswer,
  "session.venue_decide": venueDecide,
  "session.venue_status": venueRowAnswer,
  "session.venue_pause": venuePause,
  "session.venue_resume": venueResume,
  "session.queue_remote": noServer("session.queue_remote"),
  "session.queue_append": queueAppend,
  "session.queue_pop": queuePop,
  "session.queue_clear": queueClear,
  set_model: () => snapshot(),
  set_reasoning_effort: setReasoningEffort,
  // Lane UX-S6a: the pages' reads, only with R4_PTY_FIXTURE_PAGES=1.
  ...pageHandlers(snapshot, {
    currentProject: INVENTORY ? inventoryProject : undefined,
    switchProject: INVENTORY ? selectInventoryProject : undefined,
    afterGetState: INVENTORY ? releaseInventoryAlpha : undefined,
  }),
  // 2026-12-24 (parity wave, lane pages): only with R4_PTY_FIXTURE_PAGES_MORE=1.
  ...pageMoreHandlers(snapshot, (params) => dispatchSlash(params)),
  // Lane knowledge, 2026-12-24: Changes, the catalog, Knowledge, the
  // Library's actions; with the pages' switch only (`knowledge.ts`).
  ...knowledgeHandlers(PAGES),
  // Lane research, 2026-12-25: with R4_PTY_FIXTURE_RESEARCH=1 (`research.ts`).
  ...researchHandlers(RESEARCH),
  shutdown: () => {
    setTimeout(() => process.exit(0), 20);
    return {};
  },
};

// UX review 2026-12-30 (persona-12): with R4_PTY_FIXTURE_SESSION_JOB=1 the
// session's job can be read, has a log and stops (`ux-shell2-session-job.ts`).
Object.assign(HANDLERS, sessionJobHandlers(HANDLERS.get_job));

async function answer(request: Json): Promise<void> {
  const id = request.id;
  const handler = HANDLERS[String(request.method)];
  try {
    // bridge_server answers an unrouted method with this error, so must we.
    if (!handler) throw new Error(`unknown method: ${String(request.method)}`);
    const result = await handler((request.params as Json) ?? {});
    emit({ id, ok: true, result });
  } catch (err) {
    emit({ id, ok: false, error: errorBody(err) });
  }
}

/** bridge_server._error_response's error object. */
function errorBody(err: unknown): Json {
  if (!(err instanceof TurnFailure)) return { type: "ValueError", message: err instanceof Error ? err.message : String(err) };
  const body: Json = { type: err.errorType, message: err.message };
  if (err.hint) body.hint = err.hint;
  if (err.data) body.data = err.data;
  return body;
}

/** Out-of-band lines (no id): approval / ask_user answers and cancels. */
function handleControl(line: Json): void {
  const reply = line.approval_response as { id?: unknown; decision?: unknown } | undefined;
  if (reply) {
    const key = String(reply.id);
    approvals.get(key)?.(String(reply.decision ?? "reject"));
    approvals.delete(key);
    return;
  }
  const answer = line.ask_user_response as { id?: unknown; answer?: unknown } | undefined;
  if (answer) return answerQuestion(String(answer.id), answer.answer);
  if (line.cancel_turn) cancelTurn?.();
}

/** An ask_user answer; a dismissed card sends null, read as an empty answer. */
function answerQuestion(key: string, answer: unknown): void {
  questions.get(key)?.(typeof answer === "string" ? answer : "");
  questions.delete(key);
}

/** R4_PTY_FIXTURE_LOG=<file>: append every line the TUI sends (debugging aid). */
const TRACE = process.env.R4_PTY_FIXTURE_LOG;

function trace(raw: string): void {
  if (TRACE) appendFileSync(TRACE, `${process.pid} ${raw}\n`);
}

function onLine(raw: string): void {
  trace(raw);
  let line: Json;
  try {
    line = JSON.parse(raw) as Json;
  } catch {
    return;
  }
  noteInbound(line);
  if (line.id !== undefined && line.method) void answer(line);
  else handleControl(line);
}

/** Split the stdin byte stream into lines and hand each to onLine. */
function makeLineSplitter(): (chunk: Uint8Array) => void {
  const decoder = new TextDecoder();
  let buffer = "";
  return (chunk) => {
    buffer += decoder.decode(chunk, { stream: true });
    let nl = buffer.indexOf("\n");
    while (nl !== -1) {
      const raw = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (raw) onLine(raw);
      nl = buffer.indexOf("\n");
    }
  };
}

async function main(): Promise<void> {
  const reader = Bun.stdin.stream().getReader();
  const feed = makeLineSplitter();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) feed(value);
  }
  process.exit(0);
}

void main();
