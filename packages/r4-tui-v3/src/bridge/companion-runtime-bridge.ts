/**
 * Fan Companion bridge events into agentRuntime + workspace activity for Research monitor.
 */

import { getCompanionBridge } from "./jsonl-client";
import { eventTargetTab } from "../tabs/registry";
import { applyBridgeStatePatch, mapBridgeStateToWorkspace } from "./map-state";
import { announceSandboxFromSnapshot } from "./sandbox-bridge";
import { actions, workspace, activeTab, eventScopedTab } from "../stores";
import { agentActions } from "../stores/agent-runtime";
import { ulid } from "ulid";
import { wireProjectJobEventsOnce } from "../commands/project-job-events";
import { iconizeToolLabel, isDeniedText } from "../lib/tool-glyph";
import {
  formatToolActivityEntry,
  humanizeToolInProgress,
  type ActivityLine,
} from "../lib/tool-activity";
import type { ToolArgs } from "../lib/tool-args";
import { parseToolArgs } from "../lib/tool-args";
import { bridgeRestartText, takeBridgeExit } from "../lib/bridge-exit";
import { isTodoToolName, parseTodoPayload } from "../lib/session-todos";
import type { HostResources } from "../lib/resource-monitor";
import type { KnowledgeBaseState, ScienceLoopState } from "../lib/companion-panels";
import type { AgentRuntime, AgentState, ToolSelectionRecord } from "../types";

const COMPANION_AGENT_ROLE = "companion";

/** Keyed identity for compaction notices (keeps them update-in-place; B6). */
/** One keyed "context compacted" line: the bridge event and /compact share it. */
export const COMPACTION_NOTICE_KEY = "context-compaction";

let wired = false;

/**
 * A new turn starts with an empty round accumulator: a cancelled turn whose
 * turn_stopped never came (or came late) left its lines here, and the next
 * turn's first flush carried them (TUI audit r2 #33).
 */
export function resetTurnLines(): void {
  acc().turnLines = [];
  acc().pendingToolCalls.clear();
  acc().pendingPinSlices = [];
}

/**
 * Chat tabs: the four per-turn accumulators are keyed PER TAB at use time
 * (H-7 stage 4a) — a background event under `withEventTarget` accumulates
 * on its own tab, so rounds can never merge across tabs and no swap is
 * needed at switches. The ACTIVE tab's set is the one the live pane uses.
 */
export interface TurnAccumulators {
  companionAgentId: string | null;
  pendingToolCalls: Map<string, { name: string; args: ToolArgs }>;
  turnLines: ActivityLine[];
  turnToolSelection: ToolSelectionRecord[];
  /** Stage 4 (#33): lengths of the slices flushTurnSummary appended to
   *  turnToolActivity but no pin consumed yet, FIFO. Each roundBreak pin
   *  shifts one slice and pins exactly that many lines OFF THE HEAD, so a
   *  backgrounded tab that flushed two rounds before its pump resumed pins
   *  each round's own lines, in arrival order. */
  pendingPinSlices: number[];
}
const accByTab = new Map<string, TurnAccumulators>();

/** The accumulator set for the tab the current write belongs to. */
export function acc(): TurnAccumulators {
  const id = eventTargetTab() ?? workspace.activeChatTabId ?? "";
  let owned = accByTab.get(id);
  if (!owned) {
    owned = {
      companionAgentId: null,
      pendingToolCalls: new Map(),
      turnLines: [],
      turnToolSelection: [],
      pendingPinSlices: [],
    };
    accByTab.set(id, owned);
  }
  return owned;
}

/** Opencode-style workspace greeting — one upserted notice at bridge init. */
const WORKSPACE_GREETING_KEY = "workspace-greeting";

/**
 * Close the current round's tool-activity slice: mirror the accumulated
 * lines into the turn slice (the chat stream's roundBreak chunk or the
 * message finalizer pins them under the matching assistant segment) and
 * reset the accumulator so the next round starts empty.
 * Exported so companion-chat can flush on normal (non-interrupted) completion.
 */
export function flushTurnSummary(): void {
  if (acc().turnLines.length > 0) {
    actions.setTurnToolActivity([...acc().turnLines]);
    acc().pendingPinSlices.push(acc().turnLines.length);
  }
  flushToolSelectionRollup();
  acc().turnLines = [];
}

/** Length of the oldest unpinned flushed slice (0 when none is pending). */
export function shiftTurnPinSlice(): number {
  const next = acc().pendingPinSlices.shift();
  return next ?? 0;
}

/** Drop every pending slice marker (the drain pin consumed them all). */
export function clearTurnPinSlices(): void {
  acc().pendingPinSlices = [];
}

/** Build the honest roll-up line from the record alone (no extra claims). */
export function toolSelectionRollupLine(record: ToolSelectionRecord): string {
  const skillSuffix = skillsSuffix(record.selected_skills ?? []);
  if (record.strategy === "passthrough" && record.candidate_tools === record.available_tools) {
    return `⚙ all ${record.available_tools} tools available this turn${skillSuffix}`;
  }
  // The selection strategy's code name ("family", "policy_filter") stays in
  // the record; the line says it in words where there are words for it.
  const why = record.strategy === "policy_filter" ? " (limited by policy)" : "";
  return `⚙ ${record.candidate_tools} of ${record.available_tools} tools available this turn${why}${skillSuffix}`;
}

/** " · skills: code, residual-report" — the active skill NAMES (tutorial
 *  dry run 2026-11-23: a bare count taught nothing). */
function skillsSuffix(names: readonly string[]): string {
  const shown = names.filter((n) => typeof n === "string" && n.length > 0);
  return shown.length > 0 ? ` · skills: ${shown.join(", ")}` : "";
}

/** One discovered-source value as text: a count, the names, or the scalar
 *  itself (a name list used to print as "true"). */
export function discoveredValueText(value: unknown): string {
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.length > 0 ? value.map(String).join(", ") : "none";
  if (typeof value === "string" && value) return value;
  return value ? "true" : "false";
}

function discoveredLines(record: ToolSelectionRecord): string[] {
  return Object.entries(record.discovered ?? {}).map(
    ([source, value]) => `discovered ${source}: ${discoveredValueText(value)}`,
  );
}

type SelectionBuckets = ToolSelectionRecord["filtered_out"] | undefined;

type SelectionBucket = { count?: number; sample?: string[] };

/** "<label> <reason>: <count> — <sample>", or null for a malformed bucket or
 *  (with `skipEmpty`) a zero count. */
function bucketLine(label: string, reason: string, bucket: unknown, skipEmpty: boolean): string | null {
  if (!bucket || typeof bucket !== "object") return null;
  const { count = 0, sample = [] } = bucket as SelectionBucket;
  if (skipEmpty && count <= 0) return null;
  const tail = sample.length > 0 ? " — " + sample.join(", ") : "";
  return `${label} ${reason}: ${count}${tail}`;
}

function bucketLines(label: string, buckets: SelectionBuckets, skipEmpty: boolean): string[] {
  return Object.entries(buckets ?? {})
    .map(([reason, bucket]) => bucketLine(label, reason, bucket, skipEmpty))
    .filter((line): line is string => line !== null);
}

function schemaLines(record: ToolSelectionRecord): string[] {
  const est = record.schema_tokens_estimate ?? {};
  const lines = [`schema ~${est.after ?? "?"} tok (was ~${est.before ?? "?"})`];
  const wire = wireSchemaLine(record);
  if (wire) lines.push(wire);
  const skillTok = est.skill_bodies;
  if (typeof skillTok === "number" && skillTok > 0) lines.push(`skill bodies ~${skillTok} tok`);
  return lines;
}

/** Detail lines behind the roll-up row's ↵ expand (B1 pattern). */
function toolSelectionDetailLines(record: ToolSelectionRecord): string[] {
  return [
    ...discoveredLines(record),
    ...bucketLines("filtered", record.filtered_out, false),
    ...schemaLines(record),
    ...bucketLines("would filter", record.would_filter, true),
    ...(record.warnings ?? []).map((warning) => `⚠ ${warning}`),
    `latency ${record.selection_latency_ms ?? 0} ms · strategy ${record.strategy}`,
  ];
}

/** "wire ~18900 tok · 125 schemas in the request" when the companion
 *  measured the schemas actually sent ("" when it did not). */
function wireSchemaLine(record: ToolSelectionRecord): string {
  if (record.wire_tool_tokens == null && record.wire_tool_count == null) return "";
  const tokens = record.wire_tool_tokens == null ? "?" : String(record.wire_tool_tokens);
  const count = record.wire_tool_count == null ? "" : ` · ${record.wire_tool_count} schemas`;
  const callable = record.callable_tools == null ? "" : ` · ${record.callable_tools} callable`;
  return `wire ~${tokens} tok${count} in the request${callable}`;
}

function nonNegativeNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

type WireToolFields = Pick<ToolSelectionRecord, "wire_tool_tokens" | "wire_tool_count" | "callable_tools">;

/** The first field that holds a non-negative number. */
function firstCount(...values: unknown[]): number | undefined {
  for (const value of values) {
    const n = nonNegativeNumber(value);
    if (n !== undefined) return n;
  }
  return undefined;
}

/**
 * Tolerant reader for the WIRE tool-schema measure (tutorial dry run
 * 2026-11-23: the chip showed the permitted subset, ~4.1k, while every
 * session schema, ~18.6k, went on the wire). Tokens: `wire_tool_tokens`,
 * `wire_schema_tokens` (what the companion sends, tool_selection.py
 * `_add_wire_fields`) or `schema_tokens_estimate.wire`; count: `wire_tool_count`, `wire_tools` or
 * `schema_tokens_estimate.wire_count`; `callable_tools` as sent. Absent →
 * omitted, so the chip falls back to the after-estimate.
 */
export function readWireToolFields(p: Record<string, unknown>): WireToolFields {
  const est = (p.schema_tokens_estimate ?? {}) as Record<string, unknown>;
  const fields: WireToolFields = {
    wire_tool_tokens: firstCount(p.wire_tool_tokens, p.wire_schema_tokens, est.wire),
    wire_tool_count: firstCount(p.wire_tool_count, p.wire_tools, est.wire_count),
    callable_tools: firstCount(p.callable_tools),
  };
  const out: WireToolFields = {};
  for (const [key, value] of Object.entries(fields) as [keyof WireToolFields, number | undefined][]) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/** One skill activation as the companion reports it: a bare name, or
 *  {name, trigger|reason|keyword}. */
export function skillActivationLine(entry: unknown): string | null {
  if (typeof entry === "string") return entry ? `✦ skill on: ${entry}` : null;
  if (!entry || typeof entry !== "object") return null;
  const row = entry as Record<string, unknown>;
  const name = typeof row.name === "string" ? row.name : "";
  if (!name) return null;
  const why = [row.trigger, row.reason, row.keyword].find((v) => typeof v === "string" && v);
  return why ? `✦ skill on: ${name} (${String(why)})` : `✦ skill on: ${name}`;
}

/** A notice per skill the companion turned on this step, with its trigger
 *  when the record carries one (`skills_activated` / `activated_skills`). */
function announceSkillActivations(p: Record<string, unknown>): void {
  const raw = p.skills_activated ?? p.activated_skills;
  if (!Array.isArray(raw)) return;
  for (const entry of raw) {
    const line = skillActivationLine(entry);
    if (line) actions.sendSystemNotice(line);
  }
}

/** tool_selection control envelope → store + status label + turn roll-up. */
/** `value`, or `fallback` when it is null/undefined (typed as the fallback). */
function orDefault<T>(value: unknown, fallback: T): T {
  return (value ?? fallback) as T;
}

/** The tool_selection envelope as a record (missing fields default). */
function toolSelectionRecordFrom(p: Record<string, unknown>): ToolSelectionRecord {
  return {
    version: Number(orDefault(p.version, 1)),
    session_id: String(orDefault(p.session_id, "")),
    turn_id: String(orDefault(p.turn_id, "")),
    step_index: Number(orDefault(p.step_index, 0)),
    available_tools: Number(orDefault(p.available_tools, 0)),
    discovered: orDefault<Record<string, unknown>>(p.discovered, {}),
    filtered_out: orDefault<ToolSelectionRecord["filtered_out"]>(p.filtered_out, {}),
    candidate_tools: Number(orDefault(p.candidate_tools, 0)),
    selected_tools: orDefault<string[]>(p.selected_tools, []),
    selected_skills: orDefault<string[]>(p.selected_skills, []),
    strategy: orDefault<ToolSelectionRecord["strategy"]>(p.strategy, "passthrough"),
    ranking: orDefault<unknown>(p.ranking, null),
    selection_latency_ms: Number(orDefault(p.selection_latency_ms, 0)),
    schema_tokens_estimate: orDefault<ToolSelectionRecord["schema_tokens_estimate"]>(
      p.schema_tokens_estimate,
      {},
    ),
    warnings: orDefault<string[]>(p.warnings, []),
    would_filter: orDefault<NonNullable<ToolSelectionRecord["would_filter"]>>(p.would_filter, {}),
    ...readWireToolFields(p),
  };
}

export function onToolSelection(p: Record<string, unknown>): void {
  const record = toolSelectionRecordFrom(p);
  actions.applyToolSelection(record);
  acc().turnToolSelection.push(record);
  announceSkillActivations(p);
  // Phase label: only while streaming (the phase is brief by design — the
  // roll-up record is the durable artifact, the label is the live hint).
  // Cleared at the round's response_start (below) — never outlives the
  // phase itself.
  if (eventScopedTab().chatStreaming) {
    actions.setChatTurnStatus("selecting tools");
  }
  // /logs stream: the raw record per step, verbatim (no transforms).
  actions.addEvent({
    id: ulid(),
    timestamp: new Date().toISOString(),
    type: "tool",
    actor: "companion",
    action: "tool_selection",
    detail: JSON.stringify(record),
  });
}

/** Close the per-turn selection roll-up into ONE keyed notice (B1 pattern). */
export function flushToolSelectionRollup(): void {
  const latest = acc().turnToolSelection[acc().turnToolSelection.length - 1];
  if (latest) {
    actions.upsertSystemNotice(TURN_SELECTION_NOTICE_KEY, toolSelectionRollupLine(latest));
    actions.setNoticeDetails(TURN_SELECTION_NOTICE_KEY, toolSelectionDetailLines(latest));
  }
  acc().turnToolSelection = [];
  // NOTE: activeTab().toolSelection intentionally NOT reset — the last known
  // record drives the cost-chip tool-schema suffix between turns (it is the
  // most recent MEASURED value; the chip label says 'tools ~N', not 'now').
}

/** Extract the tool event payload from the legacy {type,message,data} envelope. */
function toolEventData(raw: Record<string, unknown>): Record<string, unknown> {
  const data = raw.data;
  return data && typeof data === "object" ? (data as Record<string, unknown>) : {};
}

/** The agent declared its plan — surface the Todos tab (job-logs precedent). */
function focusTodosTab(): void {
  if (!workspace.activityOpen) actions.toggleActivityConsole();
  actions.setActivityTab("todos");
}

function toolEventName(raw: Record<string, unknown>): string {
  const data = toolEventData(raw);
  return String(data.name ?? raw.name ?? raw.tool ?? "tool");
}

function ensureCompanionAgent(task: string): string {
  const current = acc().companionAgentId;
  if (current) {
    const existing = agentActions.getAgentById(current);
    if (
      existing &&
      existing.state !== "completed" &&
      existing.state !== "failed" &&
      existing.state !== "cancelled"
    ) {
      agentActions.patchAgent(current, {
        currentTask: task,
        state: "running",
      });
      return current;
    }
  }
  const created = agentActions.createAgent({
    role: COMPANION_AGENT_ROLE,
    goal: "Companion research turn",
    state: "running",
    currentTask: task,
    progress: 10,
    permissions: { egress: "controlled", filesystem: "read_only", compute: "none" },
    budget: { maxTokens: 100000, maxIterations: 50 },
  });
  acc().companionAgentId = created;
  agentActions.refreshMissionControl();
  return created;
}

const subagentSpawnIds = new Set<string>();
const TERMINAL_AGENT_STATES = new Set<AgentState>(["completed", "failed", "cancelled"]);

function isTerminalAgent(state: AgentState): boolean {
  return TERMINAL_AGENT_STATES.has(state);
}

function subagentAgentId(data: Record<string, unknown>): string {
  return typeof data.agent_id === "string" ? data.agent_id.trim() : "";
}

function subagentTurn(data: Record<string, unknown>): number {
  const turn = data.subagent_turn;
  return typeof turn === "number" && Number.isInteger(turn) && turn >= 0 ? turn : 0;
}

function subagentSpawnKey(agentId: string, data: Record<string, unknown>): string {
  return `${agentId}:${subagentTurn(data)}`;
}

function subagentResultIsOld(existing: AgentRuntime | undefined, data: Record<string, unknown>): boolean {
  if (!existing) return false;
  const turn = subagentTurn(data);
  const currentTurn = existing.subagentTurn ?? 0;
  if (turn < currentTurn) return true;
  return turn === currentTurn && isTerminalAgent(existing.state);
}

function subagentLineage(data: Record<string, unknown>): Partial<AgentRuntime> {
  const lineage: Partial<AgentRuntime> = { subagentTurn: subagentTurn(data) };
  if (typeof data.child_session_id === "string") lineage.sessionId = data.child_session_id;
  if (typeof data.parent_session_id === "string") lineage.parentSessionId = data.parent_session_id;
  if (typeof data.parent_agent_id === "string") lineage.parentAgentId = data.parent_agent_id;
  return lineage;
}

function subagentNeedsRunning(data: Record<string, unknown>, existing: AgentRuntime): boolean {
  return !isTerminalAgent(existing.state) || subagentTurn(data) > (existing.subagentTurn ?? 0);
}

function subagentResultState(data: Record<string, unknown>): AgentState {
  const status = String(data.status ?? "");
  if (status === "completed") return "completed";
  if (status === "cancelled") return "cancelled";
  return "failed";
}

function subagentResultError(
  raw: Record<string, unknown>,
  data: Record<string, unknown>,
  state: AgentState,
): string | undefined {
  if (state === "completed") return undefined;
  return String(data.error ?? raw.message ?? "") || undefined;
}

function subagentTask(raw: Record<string, unknown>, data: Record<string, unknown>): string {
  return String(data.task ?? raw.message ?? "sub-agent result").trim() || "running";
}

function createSubagentRow(
  raw: Record<string, unknown>,
  data: Record<string, unknown>,
  agentId: string,
  updates: Partial<AgentRuntime>,
): void {
  const name = String(raw.name ?? raw.agent ?? raw.message ?? "sub-agent");
  agentActions.createAgent({
    id: agentId,
    role: name.slice(0, 32) as "companion",
    goal: "Spawned by Companion",
    currentTask: subagentTask(raw, data),
    permissions: { egress: "none", filesystem: "read_only", compute: "none" },
    budget: { maxIterations: 20 },
    ...subagentLineage(data),
    ...updates,
  });
}

function onAgentSpawn(raw: Record<string, unknown>): void {
  const data = toolEventData(raw);
  const agentId = subagentAgentId(data);
  const spawnKey = subagentSpawnKey(agentId, data);
  if (!agentId || subagentSpawnIds.has(spawnKey)) return;
  subagentSpawnIds.add(spawnKey);
  const existing = agentActions.getAgentById(agentId);
  if (existing) {
    const updates: Partial<AgentRuntime> = {
      ...subagentLineage(data),
      currentTask: subagentTask(raw, data),
    };
    if (subagentNeedsRunning(data, existing)) {
      updates.state = "running";
      updates.progress = 5;
      updates.errorMessage = undefined;
    }
    agentActions.patchAgent(agentId, updates);
  } else {
    createSubagentRow(raw, data, agentId, { state: "running", progress: 5 });
  }
  agentActions.refreshMissionControl();
}

function onAgentResult(raw: Record<string, unknown>): void {
  const data = toolEventData(raw);
  const agentId = subagentAgentId(data);
  if (!agentId) return;
  const existing = agentActions.getAgentById(agentId);
  if (subagentResultIsOld(existing, data)) return;
  const state = subagentResultState(data);
  const updates: Partial<AgentRuntime> = {
    ...subagentLineage(data),
    state,
    progress: state === "completed" ? 100 : existing?.progress,
    errorMessage: subagentResultError(raw, data, state),
  };
  if (existing) {
    agentActions.patchAgent(agentId, updates);
  } else {
    createSubagentRow(raw, data, agentId, updates);
  }
  agentActions.refreshMissionControl();
}

/** The chat line for a context_pack event: the retrieval result, or — when
 *  the router skipped the turn and says why — "retrieval skipped: <reason>"
 *  (tutorial dry run 2026-11-23: auto skipped silently). */
export function contextPackLine(data: Record<string, unknown>, message: string): string | null {
  if (data.kind !== "context_pack") return null;
  if (data.action === "skip") {
    const reason = typeof data.reason === "string" ? data.reason.trim() : "";
    return reason ? `⌕ retrieval skipped: ${reason}` : null;
  }
  return message ? `⌕ ${message}` : null;
}

/** B6: the companion rewrote earlier turns into a summary — tell the user
 *  exactly what changed under the model's memory. */
function onContextCompact(raw: Record<string, unknown>): void {
  const message = String(raw.message ?? "Conversation compacted").trim();
  const data = toolEventData(raw);
  const summary = typeof data.summary === "string" ? data.summary.trim() : "";
  const kept = typeof data.kept_messages === "number" ? data.kept_messages : null;
  const keptNote = kept === null ? "" : ` (kept ${kept} msgs)`;
  actions.upsertExchangeNotice(
    COMPACTION_NOTICE_KEY,
    `⇅ context compacted${keptNote} — ${message.replace(/\.+$/, "")}`.replace(/\s+/g, " ").trim(),
  );
  if (summary) {
    actions.setNoticeDetails(COMPACTION_NOTICE_KEY, summary.split("\n").filter(Boolean));
  }
}

function onThinkingEvent(raw: Record<string, unknown>): void {
  // ADR-093 D-8: the harness pre-retrieved passages before round 1
  // ("Retrieved 3 passages (sufficient)"). The bridge forwards only the
  // context_pack kind; the line goes to chat so the user sees what evidence
  // the model was given (review r4-harness-9, 2026-10-10).
  const data = toolEventData(raw);
  const message = String(raw.message ?? "").trim();
  const packLine = contextPackLine(data, message);
  if (packLine) actions.sendSystemNotice(packLine);
  // ADR-093 D-14 (C22): once per session, the session model's scale is
  // unknown, so it reads with the medium retrieval profile; the notice says
  // how to set it (`r4 model scale set`).
  if (data.kind === "model_scale" && message) {
    actions.sendSystemNotice(`⚖ ${message}`);
  }
}

function onResponseStart(): void {
  // Round boundary: CLOSE the tool-activity slice. The chat stream's
  // roundBreak chunk pins the accumulated lines under the text round that
  // triggered them; the slice FIFO (stage 4) pairs every flush with its
  // own pin in arrival order, even when a backgrounded tab's pump only
  // resumes after several flushes (TUI audit r2 #33).
  flushTurnSummary();
  // Phase honesty (2026-10-06 report): the round's model stream has
  // started, so the pre-call phase is over — "selecting tools" (set
  // per round in onToolSelection) and any stale tool label from the
  // previous round must drop here, or the status line pins
  // "selecting tools" for the whole generation (phase truth order:
  // tool_selection → response_start → chunks/tool_call).
  actions.setChatTurnStatus(null);
}

function onToolProblem(raw: Record<string, unknown>, type: string): void {
  const tool = toolEventName(raw);
  const data = toolEventData(raw);
  const entry = formatToolActivityEntry({
    type,
    message: String(raw.message ?? ""),
    data: { name: tool, arguments: data.arguments },
  });
  if (entry) {
    acc().turnLines.push(entry);
  }
  if (type === "tool_blocked") {
    // Chat-visible marker (2026-10-06 report): a policy denial otherwise
    // shows ONLY in the activity console — from chat the agent looks
    // silently stopped until its next text round lands.
    const msg = String(raw.message ?? "").trim() || `Tool ${tool} blocked`;
    actions.sendSystemNotice(
      `⛔ ${msg} — the agent was told not to retry it and to explain how to proceed.`,
    );
  }
  agentActions.refreshMissionControl();
}

/** Todo mirror: todowrite rewrites the whole list — mirror it verbatim. */
function mirrorTodoCall(tool: string, args: ToolArgs): void {
  if (!isTodoToolName(tool)) return;
  const todos = parseTodoPayload(args);
  if (todos) {
    actions.setSessionTodos(todos);
    focusTodosTab();
  }
}

function setStreamingToolStatus(tool: string, liveLabel: string): void {
  if (!eventScopedTab().chatStreaming) return;
  actions.setChatTurnStatus(iconizeToolLabel(tool, liveLabel));
  // ask_user shows a dedicated overlay when ask_user_request arrives;
  // surface a clearer mid-status until then.
  if (/ask_user/i.test(tool)) {
    actions.setChatTurnStatus("Waiting for your answer (ask_user)…");
  }
}

function onToolCall(raw: Record<string, unknown>): void {
  const tool = toolEventName(raw);
  const data = toolEventData(raw);
  const args = parseToolArgs(data.arguments);
  const callId = String(data.tool_call_id ?? "");
  if (callId) acc().pendingToolCalls.set(callId, { name: tool, args });
  mirrorTodoCall(tool, args);
  const liveLabel = humanizeToolInProgress(tool, args);
  ensureCompanionAgent(tool);
  agentActions.addTimelineEntry(
    "hypothesis_created",
    iconizeToolLabel(tool, liveLabel),
    undefined,
    acc().companionAgentId ?? undefined,
  );
  actions.addEvent({
    id: ulid(),
    timestamp: new Date().toISOString(),
    type: "tool",
    actor: "companion",
    action: "tool_call",
    detail: liveLabel.slice(0, 80),
  });
  setStreamingToolStatus(tool, liveLabel);
  agentActions.refreshMissionControl();
}

/** One handler per bridge event type (a table, so the dispatcher stays flat). */
const BRIDGE_EVENT_HANDLERS: Record<string, (raw: Record<string, unknown>, type: string) => void> = {
  context_compact: (raw) => onContextCompact(raw),
  thinking: (raw) => onThinkingEvent(raw),
  response_start: () => onResponseStart(),
  tool_blocked: (raw, type) => onToolProblem(raw, type),
  tools_disabled: (raw, type) => onToolProblem(raw, type),
  error: (raw, type) => onToolProblem(raw, type),
  tool_call: (raw) => onToolCall(raw),
  tool_result: (raw) => onToolResult(raw),
  agent_spawn: (raw) => onAgentSpawn(raw),
  agent_result: (raw) => onAgentResult(raw),
};

/** Exported so bridge-level tests can drive the event state machine directly. */
export function onBridgeEvent(raw: Record<string, unknown>): void {
  const type = String(raw.type ?? "");
  const handler = Object.hasOwn(BRIDGE_EVENT_HANDLERS, type) ? BRIDGE_EVENT_HANDLERS[type] : undefined;
  handler?.(raw, type);
}

/**
 * The tool's full output. The bridge forwards TOOL_RESULT as
 * {type, message, data:{name, result, tool_call_id}}: `message` is the
 * 200-char preview, `data.result` the full text (≤2000). `raw.result` is the
 * legacy flat shape some tests still send.
 */
function toolResultText(raw: Record<string, unknown>, data: Record<string, unknown>): unknown {
  return data.result ?? raw.result;
}

function toolResultDetail(raw: Record<string, unknown>, fullResult: unknown, tool: string): string {
  if (typeof raw.message === "string") return raw.message.slice(0, 120);
  if (typeof fullResult === "string") return fullResult.slice(0, 120);
  return `Completed ${tool}`;
}

/** Todo mirror on result (fallback when the call's args were not seen). */
function mirrorTodosFromResult(
  raw: Record<string, unknown>,
  args: unknown,
  fullResult: unknown,
): void {
  const todos = parseTodoPayload(args) ?? parseTodoPayload(fullResult) ?? parseTodoPayload(raw.message);
  if (!todos) return;
  actions.setSessionTodos(todos);
  focusTodosTab();
}

/** Waiting (not running) so the Agents panel doesn't show "done: tool" @ 95% as active work. */
function markCompanionWaiting(tool: string): void {
  const current = acc().companionAgentId;
  if (!current) return;
  const agent = agentActions.getAgentById(current);
  const progress = Math.min(90, (agent?.progress ?? 20) + 15);
  agentActions.updateAgentProgress(current, progress, `finished ${tool}`);
  agentActions.patchAgent(current, { state: "waiting", currentTask: `last: ${tool}` });
}

function recordToolResult(tool: string, entry: ActivityLine | null, detail: string): void {
  agentActions.addTimelineEntry(
    "finding_registered",
    entry?.text ?? iconizeToolLabel(tool, `Result: ${tool}`),
    detail,
    acc().companionAgentId ?? undefined,
  );
  actions.addEvent({
    id: ulid(),
    timestamp: new Date().toISOString(),
    type: "tool",
    actor: "companion",
    action: "tool_result",
    detail: (entry ? entry.text : tool).slice(0, 80),
  });
  agentActions.addExplanation({
    decisionId: ulid(),
    decisionType: "tool_result",
    target: tool,
    reasoningChain: [`Companion invoked ${tool}`, detail],
    graphPaths: [],
    supportingEvidence: [],
    confidenceCalculation: { prior: 0.5, likelihood: 0.6, posterior: 0.55 },
    alternatives: [],
    rejected: [],
    timestamp: new Date().toISOString(),
    agentId: acc().companionAgentId ?? "companion",
  });
}

/** Pop the call context recorded at tool_call (args the result reuses). */
function takePendingCall(data: Record<string, unknown>): { name: string; args: ToolArgs } | undefined {
  const callId = String(data.tool_call_id ?? "");
  const pending = acc().pendingToolCalls.get(callId);
  if (callId) acc().pendingToolCalls.delete(callId);
  return pending;
}

function toolResultEntry(
  raw: Record<string, unknown>,
  tool: string,
  args: unknown,
  fullResult: unknown,
  pending: { name: string; args: ToolArgs } | undefined,
): ActivityLine | null {
  return formatToolActivityEntry(
    { type: "tool_result", message: String(raw.message ?? ""), data: { name: tool, arguments: args, result: fullResult } },
    pending ? { name: pending.name, args: pending.args } : undefined,
  );
}

function flagDeniedResult(raw: Record<string, unknown>, tool: string, detail: string): void {
  const denied = isDeniedText(detail) || isDeniedText(String(raw.message ?? ""));
  if (denied && eventScopedTab().chatStreaming) actions.setChatTurnStatus(`⛔ blocked: ${tool}`);
}

/** tool_result event → activity line, todo mirror, agent row, timeline. */
function onToolResult(raw: Record<string, unknown>): void {
  const tool = toolEventName(raw);
  const data = toolEventData(raw);
  const pending = takePendingCall(data);
  const fullResult = toolResultText(raw, data);
  const detail = toolResultDetail(raw, fullResult, tool);
  const args = pending?.args ?? data.arguments;
  if (isTodoToolName(tool)) {
    mirrorTodosFromResult(raw, args, fullResult);
    // The bridge mirrored the list into the plan graph while the tool ran;
    // reads answer mid-turn (plan H-8), so the graph follows at once.
    fetchPlanGraph();
  }
  const entry = toolResultEntry(raw, tool, args, fullResult, pending);
  if (entry) acc().turnLines.push(entry);
  flagDeniedResult(raw, tool, detail);
  markCompanionWaiting(tool);
  recordToolResult(tool, entry, detail);
  agentActions.refreshMissionControl();
}

/** Close the companion's agent row at turn end, if it is still live. */
function closeCompanionAgent(state: "completed" | "failed", currentTask: string): void {
  const current = acc().companionAgentId;
  if (!current) return;
  const agent = agentActions.getAgentById(current);
  if (!agent || !["running", "planning", "waiting"].includes(agent.state)) return;
  agentActions.patchAgent(current, { state, progress: 100, currentTask });
}

/**
 * A turn whose send was rejected (rate limit, provider error, bridge exit):
 * no result arrives, so nothing closed the agent row and the status bar
 * kept "● companion: last: <tool>" for good (UX review 2026-12-30,
 * tui-classic-rubric-16). The chat adapter calls this once the owning tab
 * is active.
 */
export function handleTurnFailed(): void {
  closeCompanionAgent("failed", "turn failed");
  agentActions.refreshMissionControl();
}

function onTurnStopped(): void {
  closeCompanionAgent("completed", "turn complete");
  actions.setChatTurnStatus(null);
  flushTurnSummary();
  agentActions.refreshMissionControl();
}

export function onProjectJobForAgents(raw: unknown): void {
  const ev = raw as { phase?: string; jobId?: string; operation?: string; message?: string };
  const phase = ev.phase ?? "";
  const op = ev.operation ?? "job";
  const jobId = ev.jobId ?? "";
  if (phase === "started") {
    agentActions.createAgent({
      role: "rc1",
      goal: `RC1 ${op}`,
      state: "running",
      currentTask: ev.message ?? `${op} ${jobId}`.trim(),
      progress: 15,
      permissions: { egress: "controlled", filesystem: "read_only", compute: "slurm" },
      budget: { maxIterations: 20 },
    });
    agentActions.addTimelineEntry("experiment_started", `RC1 ${op} started`, jobId);
    agentActions.refreshMissionControl();
    return;
  }
  if (["done", "error", "cancelled"].includes(phase)) {
    for (const a of agentActions.getAgentsByState("running").filter((x) => x.role === "rc1")) {
      agentActions.patchAgent(a.id, {
        state: phase === "done" ? "completed" : phase === "cancelled" ? "cancelled" : "failed",
        progress: phase === "done" ? 100 : a.progress,
        currentTask: `${op} ${phase}`,
      });
    }
    if (phase === "done") {
      agentActions.addExplanation({
        decisionId: ulid(),
        decisionType: "project_job",
        target: `RC1 ${op}`,
        reasoningChain: [
          `Project operation ${op} completed`,
          ev.message ? String(ev.message).slice(0, 120) : `job ${jobId}`,
        ],
        graphPaths: [],
        supportingEvidence: [],
        confidenceCalculation: { prior: 0.5, likelihood: 0.7, posterior: 0.65 },
        alternatives: [],
        rejected: [],
        timestamp: new Date().toISOString(),
        agentId: "rc1",
      });
    }
    agentActions.refreshMissionControl();
  }
}

let resourceTimer: ReturnType<typeof setInterval> | null = null;

/**
 * Poll Companion state every 5s: host resources plus the research panel feeds
 * (turn artifacts, science loop, knowledge base) — the RPCs tui-js used for
 * its research rail.
 *
 * Chat tabs: the feeds are chat-scoped, so the poller must follow the ACTIVE
 * tab's bridge — retargetResourcePolling re-arms the timer on every tab
 * switch (same cadence, new target).
 */
function startResourcePolling(bridge: ReturnType<typeof getCompanionBridge>): void {
  if (resourceTimer) return;
  beginResourcePollTimer(bridge);
}

/** Re-arm the 5s poller against a (possibly different) bridge — tab switches. */
export function retargetResourcePolling(bridge: ReturnType<typeof getCompanionBridge>): void {
  if (resourceTimer) {
    clearInterval(resourceTimer);
    resourceTimer = null;
  }
  beginResourcePollTimer(bridge);
}

/** Disarm the poller: the active tab has no bridge client yet. Its
 * init_state re-arms it (tabs/wiring retargetResourcePolling). */
export function stopResourcePolling(): void {
  if (resourceTimer) clearInterval(resourceTimer);
  resourceTimer = null;
}

/** The four read-only feeds of one poll round → their store setters. */
const RESOURCE_FEEDS: ReadonlyArray<readonly [string, (res: unknown) => void]> = [
  ["get_resources", (res) => actions.setResources((res as { resources?: HostResources } | null)?.resources ?? null)],
  ["get_artifacts", (res) => actions.setTurnArtifacts((res as { artifacts?: string[] } | null)?.artifacts ?? [])],
  ["get_science_loop", (res) => actions.setScienceLoop(isObject(res) ? (res as ScienceLoopState) : null)],
  ["get_knowledge", (res) => actions.setKnowledgeBase(isObject(res) ? (res as KnowledgeBaseState) : null)],
];

function isObject(value: unknown): boolean {
  return Boolean(value) && typeof value === "object";
}

/**
 * A poller never spawns a bridge. A running turn is no reason to wait: the
 * feeds are read RPCs, which the bridge answers mid-turn from its read pool
 * (plan H-8, 2026-10-18; before it every mid-turn RPC parked until the turn
 * ended — TUI audit r2 #25/#40).
 */
function pollerShouldWait(bridge: ReturnType<typeof getCompanionBridge>): boolean {
  return !bridge.alive;
}

/** One poll round; stops early when the bridge goes away mid-round. */
async function pollResourceFeeds(bridge: ReturnType<typeof getCompanionBridge>): Promise<void> {
  for (const [method, apply] of RESOURCE_FEEDS) {
    if (pollerShouldWait(bridge)) return;
    try {
      apply(await bridge.request(method, {}, 10_000));
    } catch {
      // Bridge momentarily down — keep the last snapshot; next tick retries.
    }
  }
}

function beginResourcePollTimer(bridge: ReturnType<typeof getCompanionBridge>): void {
  // One round at a time: a slow round must not stack a new chain per tick.
  let roundInFlight = false;
  const poll = async () => {
    if (roundInFlight || pollerShouldWait(bridge)) return;
    roundInFlight = true;
    try {
      await pollResourceFeeds(bridge);
    } finally {
      roundInFlight = false;
    }
  };
  void poll();
  resourceTimer = setInterval(() => {
    void poll();
  }, 5_000);
  resourceTimer.unref?.();
}

/** Refetch the structured Plan graph (the bridge's mirror of the todo list). */
function fetchPlanGraph(): void {
  void import("../lib/session-plan")
    .then((m) => m.fetchSessionPlan())
    .catch(() => undefined);
}

/** Turn-end views: /changes drawer (W1) + Plan tab graph, from the ACTIVE bridge. */
function refreshTurnEndViews(): void {
  // W1: refresh the session file-change snapshot at each turn end so the
  // /changes side-by-side drawer stays current without a manual refresh.
  void import("../lib/session-changes")
    .then((m) => m.fetchSessionChanges())
    .catch(() => undefined);
  // Keep the Plan tab graph in lockstep with the mirrored task graph.
  fetchPlanGraph();
}

/** turn_stopped channel (the bridge emits it only on cancel): close the agent row + refresh. */
export function handleTurnStopped(): void {
  onTurnStopped();
  refreshTurnEndViews();
}

/**
 * Normal turn end (send_message / confirm_plan resolved): the bridge emits
 * no turn_stopped line then (TUI audit r2 #24), so the chat adapter calls
 * this once the owning tab is active. `refresh` is false when the turn ran
 * on an injected bridge — the refresh RPCs go to the active tab's bridge.
 */
export function handleTurnComplete(opts: { refresh: boolean }): void {
  onTurnStopped();
  if (opts.refresh) refreshTurnEndViews();
}

/** The backend of a tab started again after it had stopped: say what the
 * restart kept, and take the "!" off the tab (tui-classic-rubric-17). */
function announceBridgeRestart(tabId: string, sessionBefore: string): void {
  // The event's own tab: a backend can start again while its tab is in the
  // background, and the tab on screen has another session id.
  actions.sendSystemNotice(bridgeRestartText(sessionBefore, eventScopedTab().sessionId ?? ""));
  actions.setTabMeta(tabId, { needsAttention: false });
}

/** init_state channel: seed inventory + chat-scoped session fields. */
export function handleInitState(snapshot: unknown): void {
  const tabId = eventTargetTab() ?? workspace.activeChatTabId;
  const sessionBefore = takeBridgeExit(tabId);
  applyBridgeStatePatch(mapBridgeStateToWorkspace(snapshot, undefined));
  if (sessionBefore !== null) announceBridgeRestart(tabId, sessionBefore);
  // Opencode-style workspace greeting: absolute root visible at boot so the
  // user knows exactly where the agent operates before the first message.
  const root =
    snapshot && typeof snapshot === "object"
      ? ((snapshot as Record<string, unknown>).workspace_root as string | undefined)
      : undefined;
  if (root) {
    actions.upsertSystemNotice(
      WORKSPACE_GREETING_KEY,
      `⌂ workspace ready: ${root}`,
    );
    actions.setNoticeDetails(WORKSPACE_GREETING_KEY, [
      "all file and shell tools resolve relative to this directory",
      "launch r4 console from another directory to change it",
    ]);
  }
  // ADR-101 D-1: the sandbox is off by default — say so, and how to turn it on.
  announceSandboxFromSnapshot(snapshot);
}

/** team_event channel: live team visibility into the teams store. */
export function handleTeamEvent(payload: unknown): void {
  void import("../stores/teams")
    .then((m) => m.teamsActions.ingestEvent(payload as import("../lib/team-live").TeamEventLine))
    .catch(() => undefined);
}

/** Attach the full channel set to ONE bridge (legacy single-bridge path; the
 *  chat-tabs wiring attaches per tab instead — tabs/wiring.ts). */
export function attachRuntimeBridgeHandlers(bridge: ReturnType<typeof getCompanionBridge>): void {
  bridge.on("event", onBridgeEvent);
  bridge.on("turn_stopped", handleTurnStopped);
  bridge.on("project_job_event", onProjectJobForAgents);
  bridge.on("control_event", onControlEvent);
  bridge.on("team_event", handleTeamEvent);
  bridge.on("init_state", (snapshot) => {
    handleInitState(snapshot);
    startResourcePolling(getCompanionBridge());
  });
  // round-3 task 7: one-line notice when the bridge's r4 source drifted
  bridge.on("source_stale", (msg: string) => {
    actions.sendSystemNotice(`[stale] ${msg}`);
  });
}

/** Wire once on live app mount — tools + project jobs. */
export function wireCompanionRuntimeBridge(): void {
  if (wired) return;
  wired = true;
  wireProjectJobEventsOnce();
  const bridge = getCompanionBridge();
  attachRuntimeBridgeHandlers(bridge);
  startResourcePolling(bridge);
  // Start the bridge at launch so init_state (all builtin/local skills, config)
  // lands immediately — previously triggered only on first chat request, which
  // made /skills look empty until the user chatted (S2 freeze chain report).
  void bridge.ensureStarted().catch((err) => {
    actions.setChatFallback(
      true,
      `companion bridge unavailable: ${err instanceof Error ? err.message.slice(0, 80) : "spawn failed"}`,
    );
  });
}

/** ADR-037: per-step selection record of the in-flight turn (roll-up). */
const TURN_SELECTION_NOTICE_KEY = "tool-selection-summary";

/** C3/B4: control envelopes ({type, payload}) → workspace slices. */
export function onControlEvent(raw: unknown): void {
  const env = raw as { type?: string; payload?: unknown };
  if (env?.payload == null || typeof env.payload !== "object") return;
  const p = env.payload as Record<string, unknown>;
  // B4: live reasoning stream (thinking_delta/thinking_done) → thinking slice.
  if (env?.type === "thinking_delta") {
    actions.appendThinkingDelta(String(p.text ?? ""));
    return;
  }
  if (env?.type === "thinking_done") {
    actions.closeThinking();
    return;
  }
  if (env?.type === "tool_selection") {
    onToolSelection(p);
    return;
  }
  if (env?.type !== "cost") return;
  actions.setCostState({
    session_id: String(p.session_id ?? ""),
    model: String(p.model ?? ""),
    turn_tokens: Number(p.turn_tokens ?? 0),
    total_tokens: Number(p.total_tokens ?? 0),
    cost_usd_turn: Number(p.cost_usd_turn ?? 0),
    cost_usd_total: Number(p.cost_usd_total ?? 0),
    price_known: Boolean(p.price_known),
    context_used_tokens: Number(p.context_used_tokens ?? 0),
    context_limit_tokens: Number(p.context_limit_tokens ?? 0),
  });
}

/** Test helper */
export function resetCompanionRuntimeBridgeForTests(): void {
  wired = false;
  subagentSpawnIds.clear();
  accByTab.clear();
  acc().companionAgentId = null;
}
