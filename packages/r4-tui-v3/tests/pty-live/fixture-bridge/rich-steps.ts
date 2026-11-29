/**
 * Runners for the rich turn steps (lane UX-F1): each writes the lines the
 * real bridge writes for that moment of a turn, in the bridge's order
 * (ui/bridge_server.py `_forward_event`: the canonical control envelope
 * first, then the legacy `{event}` line).
 *
 * What the real wire does NOT carry is left out on purpose, so the reducer
 * lanes meet the same gaps: a tool result has no duration (tool_call_end
 * says `duration_ms: null`), and a blocked call has no result event.
 */

import type { AgentFixture, ToolFixture, TurnStep, UsageFixture } from "./turns";
import { emit, emitControl, emitEvent, SESSION_ID, sleep } from "./wire-out";

type Json = Record<string, unknown>;
type StepOf<K extends string> = Extract<TurnStep, Record<K, unknown>>;

/** What the server lends the runners: its pending-answer queues. */
export interface StepHost {
  /** The next approval request id and the decision it resolves to. */
  askApproval(): { id: number; decision: Promise<string> };
  /** The next ask_user request id and the answer it resolves to. */
  askUser(): { id: number; answer: Promise<string> };
}

// ── usage: client.session_cost, reported as the `cost` envelope ───────────

const modelCalls: UsageFixture[] = [];
let costCursor = 0;
const CONTEXT_LIMIT = 128_000;

const totalTokens = (call: UsageFixture) => call.prompt + call.completion;
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const round6 = (value: number) => Math.round(value * 1e6) / 1e6;

/** cost_event.cost_event_payload: tokens and price of the calls since the
 * last report, session totals, the last call's prompt size as context use.
 * Nothing goes out before the first recorded model call. */
export function emitCost(): void {
  const last = modelCalls[modelCalls.length - 1];
  if (!last) return;
  const fresh = modelCalls.slice(costCursor);
  costCursor = modelCalls.length;
  emitControl("cost", {
    session_id: SESSION_ID,
    model: "fixture-model",
    turn_tokens: sum(fresh.map(totalTokens)) || totalTokens(last),
    total_tokens: sum(modelCalls.map(totalTokens)),
    cost_usd_turn: round6(sum(fresh.map((call) => call.usd))),
    cost_usd_total: round6(sum(modelCalls.map((call) => call.usd))),
    price_known: true,
    context_used_tokens: last.prompt,
    context_limit_tokens: CONTEXT_LIMIT,
  });
}

// ── tool calls ─────────────────────────────────────────────────────────────

/** tool_summaries.args_summary_for, for the tools the fixture calls: the
 * argument keys each category reads. A `*_search` tool is summarised by
 * `query` or `q` only, so grep_search and glob_search (which take `pattern`)
 * get an empty summary on the real wire, like every uncategorised tool. */
const SUMMARY_KEYS: Record<string, string[]> = {
  file_read: ["path"],
  list_dir: ["path"],
  file_write: ["path"],
  grep_search: ["query", "q"],
  glob_search: ["query", "q"],
  shell_exec: ["command"],
  python_exec: ["code"],
};

function argsSummary(name: string, args: Json): string {
  const key = (SUMMARY_KEYS[name] ?? []).find((k) => typeof args[k] === "string");
  return key ? (String(args[key]).split("\n")[0] ?? "") : "";
}

type ToolCall = Pick<ToolFixture, "id" | "name" | "args">;

/** agent `_prepare_tool_call` → TOOL_CALL: start envelope, cost, legacy line. */
function emitToolCall(call: ToolCall): void {
  emitControl("tool_call_start", {
    session_id: SESSION_ID,
    tool_call_id: call.id,
    name: call.name,
    args_summary: argsSummary(call.name, call.args),
    risk_tier: "risky",
  });
  emitCost();
  emitEvent("tool_call", `Calling tool: ${call.name}`, {
    name: call.name,
    arguments: JSON.stringify(call.args),
    tool_call_id: call.id,
  });
}

function emitToolEnd(call: ToolCall, status: "done" | "error", preview: string): void {
  emitControl("tool_call_end", {
    session_id: SESSION_ID,
    tool_call_id: call.id,
    name: call.name,
    status,
    duration_ms: null,
    result_preview: preview,
    result_truncated: false,
  });
}

const resultFields = (text: string): Json => ({
  result: text.slice(0, 2000),
  result_truncated: text.length > 2000,
  result_chars: text.length,
});

/** agent `_invoke_tool_executor` → TOOL_RESULT of a call that ran. */
function emitToolResult(call: ToolCall, result: string): void {
  emitToolEnd(call, "done", result);
  emitEvent("tool_result", result.slice(0, 200), { name: call.name, ...resultFields(result), tool_call_id: call.id });
}

/** agent `_tool_failure_text`: the model-facing failure text. */
const CONTRACT: Record<string, string> = {
  execution_error:
    "Tool execution failed. Do not loop on the exact same call — vary the arguments once if the error suggests a fix, otherwise continue from the information you already have.",
};

function failureText(kind: string, name: string, detail: string): string {
  return `${detail}\n[tool_contract:${kind} for '${name}' case] ${CONTRACT[kind]}`;
}

/** bridge_server._on_tool_approval: canonical ask, legacy ask, the answer. */
async function approved(tool: ToolFixture, host: StepHost): Promise<boolean> {
  const { id, decision } = host.askApproval();
  const fenceReason = tool.fenceReason ?? "";
  const ask = { tool: tool.name, description: tool.approval ?? "", risk_tier: "risky", agent: "", fenced: fenceReason !== "", fence_reason: fenceReason };
  const options = fenceReason ? ["once", "reject"] : ["once", "always", "reject"];
  emitControl("approval_request", { request_id: id, arguments: tool.args, session_id: SESSION_ID, ...ask });
  emit({ approval_request: { id, ...ask, session_approval_allowed: fenceReason === "", options, ...(tool.approvalDiff ?? {}) } });
  const word = await decision;
  return word !== "reject" && word !== "no";
}

/** A person's "no": agent `_denied_call(by_user=True)`. */
function emitRejected(call: ToolCall): void {
  const message = `Tool ${call.name} rejected by you`;
  emitToolEnd(call, "error", message);
  emitEvent("tool_blocked", message, { name: call.name, tool_call_id: call.id });
}

async function runTool({ tool }: StepOf<"tool">, host: StepHost): Promise<void> {
  emitToolCall(tool);
  if (tool.approval && !(await approved(tool, host))) return emitRejected(tool);
  if (tool.spawn) emitSpawn(tool.spawn);
  await sleep(tool.ms ?? 50);
  emitToolResult(tool, tool.result);
}

/** The executor raised: an `error` event (no data), then `_end_tool_call`
 * closes the call with an error result. */
async function runToolError({ toolError: tool }: StepOf<"toolError">): Promise<void> {
  emitToolCall(tool);
  await sleep(tool.ms ?? 50);
  const text = failureText("execution_error", tool.name, tool.result);
  emitEvent("error", text);
  emitToolEnd(tool, "error", text);
  emitEvent("tool_result", text.split("\n", 1)[0]!.slice(0, 200), {
    name: tool.name,
    tool_call_id: tool.id,
    status: "error",
    ...resultFields(text),
  });
}

/** The permission policy denied the call: agent `_denied_call(by_user=False)`. */
function runBlocked({ blocked: call }: StepOf<"blocked">): void {
  emitToolCall(call);
  const message = `Tool ${call.name} blocked by policy`;
  emitToolEnd(call, "error", message);
  emitEvent("tool_blocked", message, { name: call.name, tool_call_id: call.id });
}

/** The ask_user tool (bridge_server._on_ask_user): the turn waits. */
async function runAsk({ ask }: StepOf<"ask">, host: StepHost): Promise<void> {
  const call: ToolCall = { id: ask.id, name: "ask_user", args: { question: ask.question, options: ask.options } };
  emitToolCall(call);
  const { id, answer } = host.askUser();
  emit({ ask_user_request: { id, question: ask.question, options: ask.options } });
  emitToolResult(call, await answer);
}

// ── sub-agents ─────────────────────────────────────────────────────────────

/** subagent_sessions.event_data: the lineage on every lifecycle event. */
function lineage(agent: AgentFixture): Json {
  return {
    agent_id: agent.agentId,
    child_session_id: agent.childSessionId,
    parent_session_id: SESSION_ID,
    parent_agent_id: agent.parentAgentId,
    subagent_turn: 0,
  };
}

const SUBAGENT_PROMPT = "You are a sub-agent. Be concise. Return only results.";

/** agent.spawn_subagent_async `_register` → AGENT_SPAWN. The background
 * spawn has its own message and an `async: true` key; "Delegating to …" is
 * the sync spawn_subagent's line. */
function emitSpawn(agent: AgentFixture): void {
  emitEvent("agent_spawn", `Background delegation to ${agent.model}: ${agent.task.slice(0, 80)}…`, {
    ...lineage(agent),
    task: agent.task,
    system_prompt: SUBAGENT_PROMPT,
    execution_kind: "async",
    declared_tools: null,
    async: true,
    model: agent.model,
  });
}

/** agent `_emit_subagent_success` → AGENT_RESULT. */
function runAgentResult({ agentResult: agent }: StepOf<"agentResult">): void {
  emitEvent("agent_result", agent.result.slice(0, 200), {
    ...lineage(agent),
    status: "completed",
    follow_up: false,
    result_preview: agent.result.slice(0, 1200),
    result_truncated: agent.result.length > 1200,
    result_chars: agent.result.length,
    duration_ms: agent.durationMs,
  });
}

// ── context and selection ──────────────────────────────────────────────────

/** retrieval_router: the announcement and its event_data. */
function runContext({ context }: StepOf<"context">): void {
  const sids = Array.from({ length: context.n }, (_, i) => `S${i + 1}`);
  emitEvent("thinking", `Retrieved ${context.n} passages (${context.status})`, {
    kind: "context_pack",
    action: "retrieve",
    reason: "",
    status: context.status,
    n: context.n,
    sids,
    withheld: 0,
    retried: false,
    variants: 1,
    searched: context.n,
    frame: "question",
    profile: "medium",
    focus: "whole",
    focus_rules: "focus-v2",
  });
}

/** tool_selection.selection_summary_line of a record with wire fields. */
function selectionLine(record: Json): string {
  const tokens = Number(record.wire_schema_tokens ?? 0);
  const shown = tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k` : String(tokens);
  const line = `${String(record.wire_tools)} tool schemas in request (~${shown} tokens), ${String(record.callable_tools)} callable`;
  return record.strategy === "passthrough" ? line : `${line} (${String(record.strategy)})`;
}

/** bridge_server._forward_tool_selection: envelope, then the legacy line. */
function runSelection({ selection }: StepOf<"selection">, turnId: string): void {
  const record = { ...selection, turn_id: turnId };
  emitControl("tool_selection", { session_id: SESSION_ID, ...record });
  emitEvent("tool_selection", selectionLine(record), record);
}

// ── dispatch ───────────────────────────────────────────────────────────────

type Runner = (step: never, host: StepHost, turnId: string) => void | Promise<void>;

const RUNNERS: Record<string, Runner> = {
  context: runContext,
  selection: (step: StepOf<"selection">, _host, turnId) => runSelection(step, turnId),
  usage: (step: StepOf<"usage">) => void modelCalls.push(step.usage),
  tool: runTool,
  toolError: runToolError,
  blocked: runBlocked,
  ask: runAsk,
  agentResult: runAgentResult,
};

/** Run `step` when it is one of the rich kinds; false when it is not. */
export async function runRichStep(step: TurnStep, host: StepHost, turnId: string): Promise<boolean> {
  const kind = Object.keys(step).find((key) => Object.hasOwn(RUNNERS, key));
  if (!kind) return false;
  await RUNNERS[kind]!(step as never, host, turnId);
  return true;
}
