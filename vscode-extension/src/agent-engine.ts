import type * as vscode from "vscode";
import {
  GatewayClient,
  type OpenAIChatMessage,
  type OpenAITool,
  type MCPTool,
  type MCPToolCallResponse,
  type StreamDelta,
  type StreamUsage,
  GatewayError,
} from "./gateway-client";
import { AgentToolBridge, type AgentToolRequest } from "./agent-tools";
import { ThinkTagFilter } from "./think-filter";
import {
  createThinkingSequenceId,
  reportChatThinkingProgress,
  ThinkingStreamGate,
} from "./thinking";
import { isReasoningFirstModel } from "./lm-convert";
import { KNOWN_R4_TOOLS, PLAN_MODE_SYSTEM_PROMPT, buildR4SystemPrompt } from "./shared-constants";

/**
 * Maximum token budget for conversation history (rough estimate).
 * When exceeded, older tool results are trimmed to keep context window from overflowing.
 */
const MAX_CONTEXT_TOKENS = 128_000;

/**
 * Maximum number of tool call results to retain in history.
 * Older results beyond this count are summarised (not dropped entirely).
 */
const MAX_TOOL_RESULTS = 20;

/** Model calls in one turn before it stops asking for tools. */
const MAX_TOOL_ROUNDS = 10;

export interface AgentTurnConfig {
  messages: { role: string; content: string }[];
  model: string;
  enableToolCalls: boolean;
  mode: string;
  autoApprove: boolean;
  /** Extra system text (open files, plan rules), added after the system prompt. */
  context?: string[];
}

/** Platform tools that only read; every other tool asks before it runs. */
const READ_ONLY_TOOLS = new Set(KNOWN_R4_TOOLS.map((t) => t.name));

/** Asks the user whether a tool may run. */
export type ToolApprover = (
  toolName: string,
  args: Record<string, unknown>,
) => Promise<boolean>;

export interface AgentTurnResult {
  content: string;
  toolCalls: AgentToolCallInfo[];
  hasThinking: boolean;
  /** Token usage from the last streamed turn (populated when B13 is enabled). */
  usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
  /** Follow-up suggestion messages (B14). */
  followUp?: string;
}

export interface AgentToolCallInfo {
  toolName: string;
  success: boolean;
  error?: string;
}

type ChatRequest = Parameters<GatewayClient["chatCompletionStream"]>[0];

interface ToolCallAccum {
  id: string;
  name: string;
  argsJson: string;
}

/** Dedup key for tool calls: (name, argsJson) → result text. */
interface ToolDedupKey {
  name: string;
  argsJson: string;
}

function toolDedupKey(tc: ToolCallAccum): ToolDedupKey {
  return { name: tc.name, argsJson: tc.argsJson || "{}" };
}

function dedupKeyHash(key: ToolDedupKey): string {
  // Simple deterministic hash: encode(name||argsJson)
  const raw = `${key.name}||${key.argsJson}`;
  let hash = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw.charCodeAt(i);
    hash = ((hash << 5) - hash + ch) | 0;
  }
  return `h_${Math.abs(hash).toString(36)}`;
}

/** #214: parse tool-call argument JSON. A parse failure returns argsError so
 *  the engine can reject the call instead of executing with silent "{}" args. */
function parseToolArgs(tc: ToolCallAccum): { args: Record<string, unknown>; argsError?: string } {
  try {
    const parsed = JSON.parse(tc.argsJson || "{}");
    return { args: parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {} };
  } catch (err) {
    return { args: {}, argsError: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Convert KNOWN_R4_TOOLS to OpenAI tool schemas.
 * These act as fallback tools when MCP tools list is empty.
 */
export function knownToolsToSchemas(): OpenAITool[] {
  return KNOWN_R4_TOOLS.map((t) => ({
    type: "function",
    function: {
      name: t.name,
      description: t.description,
      parameters: { type: "object", properties: {} },
    },
  }));
}

/** One leading system message: many chat templates refuse a later one. */
export function assembleMessages(
  config: AgentTurnConfig,
  basePrompt: () => string,
): OpenAIChatMessage[] {
  const system = config.messages.filter((m) => m.role === "system").map((m) => m.content);
  const parts = [...(system.length > 0 ? system : [basePrompt()]), ...(config.context ?? [])];
  if (config.mode === "plan") {
    parts.push(PLAN_MODE_SYSTEM_PROMPT);
  }
  return [
    { role: "system", content: parts.join("\n\n") },
    ...config.messages
      .filter((m) => m.role !== "system")
      .map((m) => ({ role: m.role as OpenAIChatMessage["role"], content: m.content })),
  ];
}

/** The tools offered to the model: the platform's own list with its argument
 * schemas, or the known read tools when the platform's list is not available. */
export function assembleTools(
  mcpTools: readonly MCPTool[],
  workspaceTools: readonly { name: string; description: string }[],
): OpenAITool[] {
  const empty = { type: "object", properties: {} };
  const listed: OpenAITool[] = [...mcpTools, ...workspaceTools].map((t) => ({
    type: "function",
    function: {
      name: t.name,
      description: t.description ?? "",
      parameters: (t as MCPTool).inputSchema ?? empty,
    },
  }));
  if (mcpTools.length > 0) {
    return listed;
  }
  const names = new Set(listed.map((t) => t.function.name));
  return [...listed, ...knownToolsToSchemas().filter((t) => !names.has(t.function.name))];
}

/** Add streamed fragments to their call. `index` names the call; a server that
 * omits it is followed by id: a new id starts a new call. */
export function accumulateToolDeltas(
  calls: ToolCallAccum[],
  deltas: NonNullable<StreamDelta["tool_calls"]>,
  round: number,
): void {
  for (const tc of deltas) {
    const index = tc.index ?? unindexedSlot(calls, tc.id);
    const call = (calls[index] ??= { id: `tc_${round}_${index}`, name: "", argsJson: "" });
    call.id = tc.id || call.id;
    call.name = tc.function?.name || call.name;
    call.argsJson += tc.function?.arguments ?? "";
  }
}

function unindexedSlot(calls: ToolCallAccum[], id: string | undefined): number {
  const last = calls.length - 1;
  const continues = last >= 0 && (!id || calls[last].id === id);
  return continues ? last : calls.length;
}

/** One turn as it grows: what is sent, what was run, what will be shown. */
interface Turn {
  config: AgentTurnConfig;
  token: vscode.CancellationToken;
  messages: OpenAIChatMessage[];
  tools: OpenAITool[];
  /** Tool calls and their results, sent after `messages`. */
  history: OpenAIChatMessage[];
  /** B8: the conversation alone fills the window, so old results are cut. */
  overBudget: boolean;
  round: number;
  infos: AgentToolCallInfo[];
  /** B9: results by call, so an identical call does not run twice. */
  seen: Map<string, string>;
  output: string[];
  usage?: StreamUsage;
  followUp?: string;
}

interface ToolOutcome {
  text: string;
  success: boolean;
  error?: string;
}

/** One streamed reply: visible text, reasoning and tool calls, sorted. */
class ReplyReader {
  readonly content: string[] = [];
  calls: ToolCallAccum[] = [];
  private readonly gate = new ThinkingStreamGate();
  private readonly filter: ThinkTagFilter;
  private sawReasoning = false;
  private started = false;

  constructor(
    private readonly round: number,
    private readonly reasoningFirst: boolean,
    private readonly showThinking: (text: string) => void,
    onThinkTag: (text: string) => void,
  ) {
    this.filter = new ThinkTagFilter(onThinkTag);
  }

  push(delta: StreamDelta): void {
    if (delta.tool_calls?.length) accumulateToolDeltas(this.calls, delta.tool_calls, this.round);
    if (delta.content) this.pushText(delta.content);
    if (delta.reasoning) {
      this.sawReasoning = true;
      this.gate.reportThinking(this.showThinking, delta.reasoning);
    }
  }

  private pushText(text: string): void {
    if (!this.started && this.reasoningFirst && !this.sawReasoning) this.filter.beginInThinking();
    this.started = true;
    this.show(this.filter.push(text));
  }

  private show(text: string): void {
    if (!text) return;
    this.gate.markAnswerStarted();
    this.content.push(text);
  }

  /** The stream broke: calls received so far may be incomplete and do not run. */
  fail(err: unknown): void {
    this.calls = [];
    this.content.push(`\n> ❌ *Streaming error: ${errorMessage(err)}*\n`);
  }

  end(): void {
    this.show(this.filter.flush());
    // A server may number calls with gaps; a call with no name cannot run.
    this.calls = this.calls.filter((tc) => tc?.name);
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** B10: a 400 that names the tools means the model does not take them. */
function isToolRejection(err: unknown): boolean {
  return (
    err instanceof GatewayError &&
    err.status === 400 &&
    /tool|function/.test(err.body || err.message || "")
  );
}

/** B11: what the model reads about a failed call; the loop goes on. */
function failedCall(tool: string, err: unknown): ToolOutcome {
  const error = errorMessage(err);
  return {
    success: false,
    error,
    text:
      `❌ Tool \`${tool}\` failed: ${error}\n\n` +
      `*The tool execution errored, but the agent loop continues.*\n` +
      `The model can adjust arguments or try a different approach.`,
  };
}

function malformedCall(tool: string, argsError: string): ToolOutcome {
  return {
    success: false,
    error: `malformed tool-call arguments JSON: ${argsError}`,
    text:
      `❌ Tool \`${tool}\` rejected: unreadable arguments JSON (${argsError})\n\n` +
      `*The model emitted malformed tool arguments and the call was NOT executed.*\n` +
      `Re-emit the same tool call with valid JSON arguments.`,
  };
}

/** A call's lines in the answer. */
function shownOutcome(tool: string, outcome: ToolOutcome): string {
  const long = outcome.success && outcome.text.length > 2000;
  const text = long ? `${outcome.text.slice(0, 2000)}…` : outcome.text;
  const head = outcome.success ? `✅ Tool \`${tool}\` executed` : `❌ Tool \`${tool}\` failed`;
  return `> ${head}\n> \`\`\`\n${text}\n> \`\`\``;
}

/** B14: the follow-up offered after the answer. */
function followUpFor(infos: AgentToolCallInfo[], answered: boolean): string | undefined {
  const failed = infos.filter((t) => !t.success).map((t) => t.toolName);
  if (failed.length > 0) {
    return `Some tools failed (${failed.join(", ")}). Would you like me to try again with adjusted arguments or a different approach?`;
  }
  if (infos.length > 0) return "Task complete. Would you like me to do anything else?";
  return answered ? "Anything else you'd like me to help with?" : undefined;
}

export class AgentEngine {
  private stream: vscode.ChatResponseStream | null = null;
  private thinkingId: string;
  private thinkingHasEmitted = false;

  constructor(
    private readonly client: GatewayClient,
    private readonly toolBridge: AgentToolBridge | undefined,
    private readonly mcpTools: MCPTool[],
    private readonly workspaceTools: { name: string; description: string }[],
    private readonly autoApprove: boolean,
    private readonly onToolCall: (toolName: string) => void,
    private readonly onToolResult: (
      toolName: string,
      success: boolean,
      error?: string,
    ) => void,
    /** Without it, a tool that is not read-only is refused. */
    private readonly approve: ToolApprover = async () => false,
  ) {
    this.thinkingId = createThinkingSequenceId();
  }

  async runTurn(
    config: AgentTurnConfig,
    token: vscode.CancellationToken,
    stream: vscode.ChatResponseStream,
  ): Promise<AgentTurnResult> {
    this.stream = stream;
    const turn = this.startTurn(config, token);
    while (turn.round < MAX_TOOL_ROUNDS && !token.isCancellationRequested) {
      this.trimHistory(turn);
      const messages = [...turn.messages, ...turn.history];
      const reply = await this.streamReply(turn, messages);
      if (!reply) {
        await this.answerWithoutTools(turn, messages);
        break;
      }
      if (reply.calls.length === 0) {
        this.finish(turn, reply.content);
        break;
      }
      await this.runCalls(turn, reply.calls);
      turn.round++;
    }
    // Rendered once by the participant, so VS Code does not show it twice.
    return {
      content: turn.output.join("\n\n"),
      toolCalls: turn.infos,
      hasThinking: this.thinkingHasEmitted,
      usage: turn.usage,
      followUp: turn.followUp,
    };
  }

  private startTurn(config: AgentTurnConfig, token: vscode.CancellationToken): Turn {
    const messages = assembleMessages(config, () =>
      buildR4SystemPrompt(this.mcpTools, this.workspaceTools),
    );
    return {
      config,
      token,
      messages,
      tools: config.enableToolCalls ? assembleTools(this.mcpTools, this.workspaceTools) : [],
      history: [],
      overBudget: estimateTokens(messages) > MAX_CONTEXT_TOKENS,
      round: 0,
      infos: [],
      seen: new Map(),
      output: [],
    };
  }

  private trimHistory(turn: Turn): void {
    if (!turn.overBudget || turn.round === 0) return;
    turn.history = trimAssistantMessages(turn.history);
    this.stream?.progress("📝 Trimming conversation history to fit context window…");
  }

  private requestFor(turn: Turn, messages: OpenAIChatMessage[]): ChatRequest {
    const request: ChatRequest = { model: turn.config.model || "", messages };
    if (turn.tools.length === 0) return request;
    return { ...request, stream_options: { include_usage: true }, tools: turn.tools, tool_choice: "auto" };
  }

  /** One model call; undefined when the model refused the tools (B10). */
  private async streamReply(
    turn: Turn,
    messages: OpenAIChatMessage[],
  ): Promise<ReplyReader | undefined> {
    const showThinking = (text: string) =>
      reportChatThinkingProgress(this.stream!, text, this.thinkingId);
    const reply = new ReplyReader(
      turn.round,
      isReasoningFirstModel(turn.config.model),
      showThinking,
      (text) => {
        this.thinkingHasEmitted = true;
        showThinking(text);
      },
    );
    try {
      await this.readStream(turn, messages, reply);
    } catch (err) {
      if (turn.tools.length > 0 && isToolRejection(err)) return undefined;
      // Any other refused request is the turn's error, not part of its answer.
      if (err instanceof GatewayError && err.status === 400) throw err;
      reply.fail(err);
    }
    reply.end();
    return reply;
  }

  private async readStream(
    turn: Turn,
    messages: OpenAIChatMessage[],
    reply: ReplyReader,
  ): Promise<void> {
    const controller = new AbortController();
    const cancelListener = turn.token.onCancellationRequested(() => controller.abort());
    try {
      const request = this.requestFor(turn, messages);
      for await (const delta of this.client.chatCompletionStream(request, controller.signal)) {
        if (turn.token.isCancellationRequested) break;
        turn.usage = delta.usage ?? turn.usage;
        reply.push(delta);
      }
    } finally {
      cancelListener.dispose();
    }
  }

  private async answerWithoutTools(turn: Turn, messages: OpenAIChatMessage[]): Promise<void> {
    const text = await retryWithoutTools(
      this.client,
      turn.config,
      messages,
      this.stream!,
      turn.token,
    );
    if (!text) return;
    turn.output.push(text);
    turn.followUp = "Retry succeeded without tools. Would you like me to do anything else?";
  }

  /** The closing text of the turn. */
  private finish(turn: Turn, content: string[]): void {
    if (content.length === 0 && turn.infos.length === 0) return;
    if (content.length === 0) {
      turn.output.push("\n> Tool execution complete. Review results above.");
    }
    turn.output.push(...content);
    turn.followUp = followUpFor(turn.infos, content.length > 0);
  }

  private async runCalls(turn: Turn, calls: ToolCallAccum[]): Promise<void> {
    turn.history.push({
      role: "assistant",
      content: null,
      tool_calls: calls.map((tc) => ({
        id: tc.id,
        type: "function",
        function: { name: tc.name, arguments: tc.argsJson || "{}" },
      })),
    });
    for (const tc of calls) {
      if (turn.token.isCancellationRequested) break;
      turn.history.push({ role: "tool", tool_call_id: tc.id, content: await this.runCall(turn, tc) });
    }
  }

  /** Run one call, or reuse the result of an identical one (B9). */
  private async runCall(turn: Turn, tc: ToolCallAccum): Promise<string> {
    const key = dedupKeyHash(toolDedupKey(tc));
    const prior = turn.seen.get(key);
    if (prior !== undefined) {
      this.stream?.progress(`Reusing prior result for \`${tc.name}\`…`);
      turn.output.push(
        `> 🔄 Tool \`${tc.name}\` (repeated call — using prior result)\n> \`\`\`\n${prior}\n> \`\`\``,
      );
      turn.infos.push({ toolName: tc.name, success: true });
      return prior;
    }
    this.onToolCall(tc.name);
    const outcome = await this.execute(tc, turn.config.autoApprove);
    if (outcome.text.length < 5000) turn.seen.set(key, outcome.text);
    this.onToolResult(tc.name, outcome.success, outcome.error);
    turn.infos.push({ toolName: tc.name, success: outcome.success, error: outcome.error });
    turn.output.push(shownOutcome(tc.name, outcome));
    return outcome.text;
  }

  private async execute(tc: ToolCallAccum, autoApprove: boolean): Promise<ToolOutcome> {
    // #214: malformed tool-args JSON must NOT execute with "{}".
    const { args, argsError } = parseToolArgs(tc);
    if (argsError) return malformedCall(tc.name, argsError);
    try {
      if (this.toolBridge && this.workspaceTools.some((t) => t.name === tc.name)) {
        return await this.callWorkspaceTool(this.toolBridge, tc.name, args, autoApprove);
      }
      const result = await this.callPlatformTool(tc.name, args, autoApprove);
      return { text: this.normalizeMcpResult(result), success: !result.isError };
    } catch (err) {
      return failedCall(tc.name, err);
    }
  }

  private async callWorkspaceTool(
    bridge: AgentToolBridge,
    name: string,
    args: Record<string, unknown>,
    autoApprove: boolean,
  ): Promise<ToolOutcome> {
    const request: AgentToolRequest = {
      sessionId: "r4-extension-session",
      requestId: `workspace-${name}-${Date.now()}`,
      toolCallId: `ws-${name}`,
      name,
      arguments: args,
      autoApprove,
    };
    const result = await bridge.call(request);
    const text = typeof result === "string" ? result : JSON.stringify(result, null, 2);
    return { text, success: true };
  }

  /** Run one platform tool; anything but a read asks the user first. */
  private async callPlatformTool(
    tool: string,
    args: Record<string, unknown>,
    autoApprove: boolean,
  ): Promise<MCPToolCallResponse> {
    const allowed =
      READ_ONLY_TOOLS.has(tool) || autoApprove || (await this.approve(tool, args));
    if (!allowed) {
      throw new Error("the user did not allow this call");
    }
    return this.client.callMCPTool({ tool, arguments: args });
  }

  /** Normalize MCP tool call response to a text string */
  private normalizeMcpResult(result: MCPToolCallResponse): string {
    if (result.isError) {
      if (Array.isArray(result.content)) {
        for (const block of result.content) {
          if (
            typeof block === "object" &&
            block !== null &&
            "text" in block
          ) {
            return `Error: ${String((block as Record<string, unknown>).text)}`;
          }
        }
      }
      return `Error: ${String(result.content)}`;
    }

    if (Array.isArray(result.content)) {
      for (const block of result.content) {
        if (
          typeof block === "object" &&
          block !== null &&
          "type" in block &&
          "text" in block
        ) {
          return (block as Record<string, unknown>).text as string;
        }
      }
      return JSON.stringify(result.content, null, 2);
    }

    if (typeof result.content === "string") return result.content;
    return JSON.stringify(result.content);
  }
}

// >-- Context management helpers (B8) ----------------------------------------

/**
 * Rough token estimator. Not exact — enough for budget tracking.
 * Rule of thumb: 1 token ≈ 4 chars for English text.
 */
function estimateTokens(messages: OpenAIChatMessage[]): number {
  let charCount = 0;
  for (const m of messages) {
    charCount += m.content?.length ?? 0;
    if (m.tool_calls) {
      for (const tc of m.tool_calls) {
        charCount += (tc.function?.arguments?.length ?? 0);
      }
    }
  }
  return Math.max(0, Math.floor(charCount / 4));
}

/**
 * Trim assistant messages when context budget is exceeded.
 * Keeps system prompt + user messages + recent assistant/tool pairs.
 * Drops/summarises older tool results (B8).
 */
export function trimAssistantMessages(
  assistantMessages: OpenAIChatMessage[],
): OpenAIChatMessage[] {
  // Each assistant message with the results of all its calls: a call whose
  // result is missing is refused by the server.
  const pairs: OpenAIChatMessage[][] = [];
  for (const msg of assistantMessages) {
    if (msg.role === "tool" && pairs.length > 0) pairs[pairs.length - 1].push(msg);
    else pairs.push([msg]);
  }

  // Keep last N pairs (B8: MAX_TOOL_RESULTS)
  const keep = pairs.slice(-MAX_TOOL_RESULTS);

  // Summarise dropped pairs into a single message
  if (pairs.length > MAX_TOOL_RESULTS) {
    const droppedCount = pairs.length - MAX_TOOL_RESULTS;
    const summaryContent =
      `*Context trimmed: ${droppedCount} prior tool execution(s) summarised for brevity.*\n\n` +
      `*(Earlier tool results were dropped to fit the context window. ` +
      `The agent has already received and processed those results.)*`;
    const summaryMsg: OpenAIChatMessage = {
      role: "assistant" as const,
      content: summaryContent,
    };
    return [summaryMsg, ...keep.flat()];
  }

  return keep.flat();
}

// >-- Tool rejection fallback (B10) ------------------------------------------

/**
 * Retry the LLM call without tools after a 400 error.
 * Returns true if a retry was performed.
 */
async function retryWithoutTools(
  client: GatewayClient,
  config: AgentTurnConfig,
  openaiMessages: OpenAIChatMessage[],
  stream: vscode.ChatResponseStream,
  token: vscode.CancellationToken,
): Promise<string | null> {
  stream.markdown(
    "> ⚠️ *Model rejected tool schemas — retrying without tools…*\n",
  );

  try {
    const controller = new AbortController();
    const cancelListener = token.onCancellationRequested(() => controller.abort());
    const results: string[] = [];

    for await (const delta of client.chatCompletionStream(
      { model: config.model || "", messages: openaiMessages },
      controller.signal,
    )) {
      if (token.isCancellationRequested) break;
      if (delta.content) results.push(delta.content);
      if (delta.reasoning) {
        // Route reasoning to thinking UI
      }
    }
    cancelListener.dispose();

    return results.join("");
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    stream.markdown(`> ❌ *Retry failed: ${errMsg}*\n`);
    return null;
  }
}
