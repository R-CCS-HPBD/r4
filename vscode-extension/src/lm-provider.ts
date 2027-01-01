/**
 * R4 Language Model Chat Provider.
 *
 * Registers UMRS Platform LLM endpoints (served through the Gateway
 * OpenAI-compatible /gw/llm/* routes) as native VS Code language models.
 * This makes them selectable in the Copilot chat/edit/agent model picker.
 *
 * Architecture: provider → GatewayClient → Gateway HTTP (/gw/llm/v1/*).
 * Multi-source: aggregates models from ALL platform sources in sources.json.
 * Tool calling is supported and mapped to/from the OpenAI tool-call wire format.
 */

import * as vscode from "vscode";
import type { StreamDelta, StreamUsage } from "./gateway-client";
import { GatewayClient, GatewayError } from "./gateway-client";
import type { LlmSourceConfig } from "./auth";
import {
  buildThinkingEffortSchema,
  collectTrailingToolResultIds,
  convertMessages,
  convertTools,
  countMessageChars,
  getConfiguredThinkingEffort,
  isReasoningFirstModel,
  modelSupportsThinking,
  resolveModelEffortConfig,
  type ModelConfigurationOptions,
  type ReasoningEffortConfig,
} from "./lm-convert";
import { estimateTokenCount, updateCharsPerToken } from "./lm-tokens";
import { getStreamDebugLogger, RequestLifecycle } from "./lm-stream-log";
import {
  cacheStreamedReasoning,
  type ReasoningEntry,
} from "./reasoning-cache";
import { createReplayMarkerPart } from "./reasoning-replay";
import { ThinkTagFilter } from "./think-filter";
import {
  createThinkingSequenceId,
  reportLanguageModelThinking,
  reportLanguageModelThinkingDone,
  ThinkingStreamGate,
} from "./thinking";
import {
  collectVisionCatalogKeys,
  filterReadyVisionModelIds,
  llmIdMatchesVisionCatalog,
  messagesHaveImages,
  pickVisionClient,
  resolveVisionProxyMessages,
} from "./vision-proxy";

export const R4_LM_VENDOR = "r4";

/** Fallback context window when an endpoint does not advertise one. */
const DEFAULT_MAX_INPUT_TOKENS = 32_000;
/**
 * Output budget advertised to VS Code's model picker and reserved when
 * computing maxInputTokens (input + output ≈ max_model_len).
 *
 * NOT sent as max_tokens on the wire — the upstream server (vLLM, LiteLLM)
 * decides the actual output limit, typically max_model_len − prompt_len.
 * This matches the "model decides" pattern used by DeepSeek V4 for Copilot.
 */
const DEFAULT_MAX_OUTPUT_TOKENS = 8_192;

/** Prefix for encoding source name in model IDs for routing. */
const LM_SOURCE_ID_PREFIX = "__r4_src:";

type ModelPickerChatInformation = vscode.LanguageModelChatInformation & {
  configurationSchema?: object;
  /** Before VS Code 1.130 a model without it is hidden in the picker. */
  isUserSelectable?: boolean;
};

type ChatRequest = Parameters<GatewayClient["chatCompletionStream"]>[0];

/** Accumulates streamed tool-call fragments keyed by their stream index. */
interface ToolCallAccumulator {
  id: string;
  name: string;
  args: string;
}

/** What the platform says about one picker entry, kept for the request path. */
interface ModelTraits {
  nativeVision: boolean;
  thinking: boolean;
  effort?: ReasoningEffortConfig;
}

interface ModelEntry {
  info: vscode.LanguageModelChatInformation;
  traits: ModelTraits;
}

interface ResponseStreamState {
  accumulatedReasoning: string;
  emittedToolCallIds: string[];
}

// ---------------------------------------------------------------------------
// Source ID encoding — embeds source name in model.id for routing back.
// ---------------------------------------------------------------------------

function encodeSourceInId(source: string, modelId: string): string {
  // No source label (active-source entries) → plain ID. Encoding an empty
  // source would produce "__r4_src::<model>", which decode/strip cannot
  // parse and the raw prefixed ID would leak to the Gateway (503).
  if (!source) return modelId;
  return `${LM_SOURCE_ID_PREFIX}${source}:${modelId}`;
}

function decodeSourceFromId(modelId: string): string | undefined {
  if (!modelId.startsWith(LM_SOURCE_ID_PREFIX)) return undefined;
  const rest = modelId.slice(LM_SOURCE_ID_PREFIX.length);
  const idx = rest.indexOf(":");
  if (idx > 0) return rest.slice(0, idx);
  return undefined;
}

function stripSourceFromId(modelId: string): string {
  // Defensive: strip the prefix even when the source segment is empty
  // ("__r4_src::model") so a malformed ID never reaches the Gateway.
  if (!modelId.startsWith(LM_SOURCE_ID_PREFIX)) return modelId;
  const rest = modelId.slice(LM_SOURCE_ID_PREFIX.length);
  const idx = rest.indexOf(":");
  return idx >= 0 ? rest.slice(idx + 1) : modelId;
}

// ---------------------------------------------------------------------------

/** Human-readable origin shown under each model in the picker. */
function buildModelDetail(sourceLabel: string, sourceKind: "platform" | "public"): string {
  const named = sourceLabel && sourceLabel !== "R4";
  if (sourceKind === "public") {
    return named ? `R4 Public (${sourceLabel})` : "R4 Public";
  }
  return named ? `UMRS Platform (${sourceLabel})` : "UMRS Platform";
}

function lower(value: unknown): string {
  return typeof value === "string" ? value.toLowerCase() : "";
}

/** The names a catalog entry goes by. */
function catalogNames(entry: any): string[] {
  return [lower(entry.id || entry.model_id), lower(entry.name)].filter(Boolean);
}

/** The longest context a running endpoint serves, by model name. */
function endpointWindows(endpoints: any[]): Map<string, number> {
  const windows = new Map<string, number>();
  for (const ep of endpoints) {
    const length = typeof ep.max_model_len === "number" ? ep.max_model_len : 0;
    for (const name of [lower(ep.served_model_name), lower(ep.model)]) {
      if (name && length > (windows.get(name) ?? 0)) windows.set(name, length);
    }
  }
  return windows;
}

function isReasoningEntry(entry: any): boolean {
  return entry.capabilities?.supports_reasoning === true || lower(entry.name).includes("thinking");
}

/** A list the source may not have: none when it cannot be read. */
async function orEmpty(list: () => Promise<any[]>): Promise<any[]> {
  try {
    return (await list()) ?? [];
  } catch {
    return [];
  }
}

/** What one source says about its models, ready to look up. */
interface SourceFacts {
  label: string;
  kind: "platform" | "public";
  catalog: any[];
  byName: Map<string, any>;
  windows: Map<string, number>;
  reasoning: Set<string>;
  visionKeys: ReturnType<typeof collectVisionCatalogKeys>;
  modelIds: string[];
}

function inputWindow(m: any, windows: Map<string, number>): number {
  const length = m.max_model_len > 0 ? m.max_model_len : windows.get(lower(m.id));
  return length ? Math.max(1024, length - DEFAULT_MAX_OUTPUT_TOKENS) : DEFAULT_MAX_INPUT_TOKENS;
}

function modelTraits(m: any, facts: SourceFacts): ModelTraits {
  return {
    nativeVision: llmIdMatchesVisionCatalog(m.id, facts.visionKeys),
    thinking: modelSupportsThinking(m.id, facts.reasoning),
    effort: resolveModelEffortConfig(m.id, facts.byName.get(lower(m.id))?.capabilities),
  };
}

function modelEntry(m: any, facts: SourceFacts): ModelEntry {
  const traits = modelTraits(m, facts);
  const hasVisionProxy = filterReadyVisionModelIds(facts.catalog, facts.modelIds, m.id).length > 0;
  const info: ModelPickerChatInformation = {
    id: encodeSourceInId(facts.label, m.id),
    name: m.id,
    family: "r4",
    version: "1.0.0",
    maxInputTokens: inputWindow(m, facts.windows),
    maxOutputTokens: DEFAULT_MAX_OUTPUT_TOKENS,
    detail: buildModelDetail(facts.label, facts.kind),
    isUserSelectable: true,
    capabilities: { toolCalling: true, imageInput: traits.nativeVision || hasVisionProxy },
  };
  if (traits.thinking && traits.effort && traits.effort.levels.length > 1) {
    info.configurationSchema = buildThinkingEffortSchema(traits.effort.levels, traits.effort.default);
  }
  return { info, traits };
}

/**
 * Build model info entries from a single client.
 * Each entry has the picker information (source-encoded ID) and its traits.
 */
async function buildModelEntries(
  client: GatewayClient,
  label: string,
  kind: "platform" | "public" = "platform",
): Promise<ModelEntry[]> {
  const models = await orEmpty(() => client.listLLMModels());
  if (models.length === 0) return [];
  const catalog = await orEmpty(() => client.listModels());
  const endpoints = await orEmpty(() => client.listEndpoints());
  const facts: SourceFacts = {
    label,
    kind,
    catalog,
    byName: new Map(catalog.flatMap((entry) => catalogNames(entry).map((name) => [name, entry]))),
    windows: endpointWindows(endpoints),
    reasoning: new Set(catalog.filter(isReasoningEntry).flatMap(catalogNames)),
    visionKeys: collectVisionCatalogKeys(catalog),
    modelIds: models.map((m) => m.id).filter(Boolean),
  };
  return models.map((m) => modelEntry(m, facts));
}

/** One streamed reply on its way to the chat: reasoning, text, tool calls. */
class ReplyStream {
  readonly state: ResponseStreamState = { accumulatedReasoning: "", emittedToolCallIds: [] };
  usage: StreamUsage | undefined;
  private readonly pending = new Map<number, ToolCallAccumulator>();
  private readonly thinkingId = createThinkingSequenceId();
  private readonly gate = new ThinkingStreamGate();
  private readonly filter = new ThinkTagFilter((text) => this.think(text));
  private sawReasoning = false;
  private started = false;

  constructor(
    private readonly progress: vscode.Progress<vscode.LanguageModelResponsePart>,
    private readonly reasoningFirst: boolean,
  ) {}

  push(delta: StreamDelta): void {
    this.usage = delta.usage ?? this.usage;
    if (delta.reasoning) {
      this.sawReasoning = true;
      this.think(delta.reasoning);
    }
    if (delta.content) this.pushText(delta.content);
    accumulateToolCalls(delta, this.pending, this.state);
  }

  private think(text: string): void {
    this.state.accumulatedReasoning += text;
    this.gate.reportThinking(
      (t) => reportLanguageModelThinking(this.progress, t, this.thinkingId),
      text,
    );
  }

  private pushText(text: string): void {
    if (!this.started && this.reasoningFirst && !this.sawReasoning) this.filter.beginInThinking();
    this.started = true;
    this.show(this.filter.push(text));
  }

  private show(text: string): void {
    if (!text) return;
    this.endThinking();
    this.gate.markAnswerStarted();
    this.progress.report(new vscode.LanguageModelTextPart(text));
  }

  private endThinking(): void {
    this.gate.finalize(() => reportLanguageModelThinkingDone(this.progress));
  }

  finish(): void {
    this.show(this.filter.flush());
    this.endThinking();
    emitToolCalls(this.pending, this.progress, this.state);
    reportReplayMarker(this.state, this.progress);
    reportUsage(this.usage, this.progress);
  }
}

// ---------------------------------------------------------------------------

export class R4LanguageModelProvider implements vscode.LanguageModelChatProvider {
  private readonly _onDidChange = new vscode.EventEmitter<void>();
  readonly onDidChangeLanguageModelChatInformation = this._onDidChange.event;

  private readonly reasoningCache = new Map<string, ReasoningEntry>();
  private isActive = true;
  private charsPerToken = 4.0;
  /** Traits by picker ID. Entries stay when a source is briefly unreachable. */
  private readonly traits = new Map<string, ModelTraits>();

  constructor(
    private readonly getClient: () => GatewayClient | undefined,
    /** All LLM-capable source configs (platform + public) for aggregation. */
    private readonly listSourceConfigs: () => LlmSourceConfig[],
    private readonly getSourceLabel: () => string = () => "R4",
  ) {}

  /** Notify VS Code that the available model set may have changed. */
  refresh(): void {
    this._onDidChange.fire();
  }

  async prepareForDeactivate(): Promise<void> {
    this.isActive = false;
    this._onDidChange.fire();
    try {
      await vscode.lm.selectChatModels({ vendor: R4_LM_VENDOR });
    } catch {
      // Host may not support selectChatModels on older builds.
    }
  }

  async provideLanguageModelChatInformation(
    _options: { readonly silent: boolean },
    _token: vscode.CancellationToken,
  ): Promise<vscode.LanguageModelChatInformation[]> {
    if (!this.isActive) {
      return [];
    }

    const activeClient = this.getClient();

    // Collect fetch promises: active source first (if available), then all
    // other sources.  We deduplicate by model ID at the aggregation step so
    // there is no need to compare URLs against private fields.
    const fetchPromises: Promise<ModelEntry[]>[] = [];

    // Active source (has a live client).
    if (activeClient) {
      fetchPromises.push(buildModelEntries(activeClient, ""));
    }

    // All sources by name, the active one last: a model served by two sources
    // goes to the source the user is on (the last entry wins below).
    const active = this.getSourceLabel();
    const configs = [...this.listSourceConfigs()].sort(
      (a, b) => Number(a.name === active) - Number(b.name === active),
    );
    for (const cfg of configs) {
      // Create a client for this source and fetch.
      const c = new GatewayClient({ baseUrl: cfg.url, token: cfg.token, kind: cfg.kind });
      fetchPromises.push(buildModelEntries(c, cfg.name, cfg.kind));
    }

    // Aggregate all results, deduplicating by the original model ID
    // (later sources overwrite earlier ones).
    const all = (await Promise.all(fetchPromises)).flat();
    const seen = new Map<string, vscode.LanguageModelChatInformation>();
    for (const { info, traits } of all) {
      this.traits.set(info.id, traits);
      seen.set(stripSourceFromId(info.id), info);
    }
    return [...seen.values()];
  }

  /** Traits of a picker entry; asks the sources once when it is not known yet. */
  private async traitsFor(
    model: vscode.LanguageModelChatInformation,
    token: vscode.CancellationToken,
  ): Promise<ModelTraits> {
    if (!this.traits.has(model.id)) {
      await this.provideLanguageModelChatInformation({ silent: true }, token);
    }
    const modelId = stripSourceFromId(model.id);
    return (
      this.traits.get(model.id) ?? {
        nativeVision: false,
        thinking: modelSupportsThinking(modelId, new Set()),
        effort: resolveModelEffortConfig(modelId),
      }
    );
  }

  /** The client and the server-side model name behind a picker ID. */
  route(pickerId: string): { client: GatewayClient | undefined; modelId: string } {
    const sourceName = decodeSourceFromId(pickerId);
    const cfg = sourceName
      ? this.listSourceConfigs().find((c) => c.name === sourceName)
      : undefined;
    return {
      client: cfg
        ? new GatewayClient({ baseUrl: cfg.url, token: cfg.token, kind: cfg.kind })
        : this.getClient(),
      modelId: stripSourceFromId(pickerId),
    };
  }

  /** Text-only models get images as a description by a vision model. */
  private async describeImagesIfNeeded(
    client: GatewayClient,
    modelId: string,
    nativeVision: boolean,
    messages: readonly vscode.LanguageModelChatRequestMessage[],
    progress: vscode.Progress<vscode.LanguageModelResponsePart>,
    token: vscode.CancellationToken,
  ): Promise<readonly vscode.LanguageModelChatRequestMessage[]> {
    if (nativeVision || !messagesHaveImages(messages)) {
      return messages;
    }
    const visionClient = pickVisionClient(
      client,
      this.listSourceConfigs(),
      (cfg) => new GatewayClient({ baseUrl: cfg.url, token: cfg.token, kind: cfg.kind }),
    );
    const resolved = await resolveVisionProxyMessages(visionClient, messages, modelId, token);
    if (resolved.notice) {
      progress.report(new vscode.LanguageModelTextPart(`${resolved.notice}\n\n`));
    }
    return resolved.messages;
  }

  async provideLanguageModelChatResponse(
    model: vscode.LanguageModelChatInformation,
    messages: readonly vscode.LanguageModelChatRequestMessage[],
    options: vscode.ProvideLanguageModelChatResponseOptions,
    progress: vscode.Progress<vscode.LanguageModelResponsePart>,
    token: vscode.CancellationToken,
  ): Promise<void> {
    const { client, modelId } = this.route(model.id);
    if (!client) {
      throw new Error("R4: not connected to Gateway. Run R4: Login to Gateway.");
    }

    const traits = await this.traitsFor(model, token);
    const isThinkingModel = traits.thinking;
    const requestMessages = await this.describeImagesIfNeeded(
      client,
      modelId,
      traits.nativeVision,
      messages,
      progress,
      token,
    );
    const openaiMessages = convertMessages(requestMessages, isThinkingModel, this.reasoningCache);
    const tools = convertTools(options.tools);
    const toolChoice = toolChoiceFor(tools.length, options.toolMode);
    // Only a level the user picked is sent; otherwise the server's default holds.
    const thinkingEffort = getConfiguredThinkingEffort(
      options as ModelConfigurationOptions,
      traits.effort?.levels ?? [],
    );
    const request: ChatRequest = {
      model: modelId,
      messages: openaiMessages,
      tools: tools.length > 0 ? tools : undefined,
      tool_choice: toolChoice,
      ...(thinkingEffort ? { reasoning_effort: thinkingEffort } : {}),
      stream_options: { include_usage: true },
    };
    const reasoningFirst = isReasoningFirstModel(modelId);
    const reply = new ReplyStream(progress, reasoningFirst);

    // Request-lifecycle diagnostics (always on, metadata only — no content).
    // Answers: is the provider invoked during the hang? first-byte latency?
    // does the request finish quickly while Copilot keeps spinning?
    const life = new RequestLifecycle(modelId);
    life.begin(
      `msgs=${openaiMessages.length} tools=${tools.length} ` +
        `toolChoice=${toolChoice ?? "none"} maxIn=${model.maxInputTokens} ` +
        `thinking=${isThinkingModel} reasoningFirst=${reasoningFirst}`,
    );
    try {
      await this.streamReply(client, request, reply, life, token);
      if (token.isCancellationRequested) {
        cacheReasoningOnCancel(isThinkingModel, reply.state, this.reasoningCache);
      }
      reply.finish();
      this.learnTokenSize(countMessageChars(openaiMessages), reply.usage);
      cacheStreamedReasoning(
        isThinkingModel,
        reply.state.accumulatedReasoning,
        reply.state.emittedToolCallIds,
        collectTrailingToolResultIds(openaiMessages),
        this.reasoningCache,
      );
    } catch (err) {
      life.error(err);
      throw readableError(err);
    } finally {
      life.end(token.isCancellationRequested, reply.state.emittedToolCallIds.length);
    }
  }

  private async streamReply(
    client: GatewayClient,
    request: ChatRequest,
    reply: ReplyStream,
    life: RequestLifecycle,
    token: vscode.CancellationToken,
  ): Promise<void> {
    const controller = new AbortController();
    const cancelListener = token.onCancellationRequested(() => controller.abort());
    const log = getStreamDebugLogger();
    try {
      for await (const delta of client.chatCompletionStream(request, controller.signal)) {
        life.onDelta(delta);
        if (token.isCancellationRequested) return;
        log?.(delta);
        reply.push(delta);
      }
    } finally {
      cancelListener?.dispose();
    }
  }

  private learnTokenSize(chars: number, usage: StreamUsage | undefined): void {
    if (usage) {
      this.charsPerToken = updateCharsPerToken(chars, usage.prompt_tokens, this.charsPerToken);
    }
  }

  async provideTokenCount(
    _model: vscode.LanguageModelChatInformation,
    text: string | vscode.LanguageModelChatRequestMessage,
    _token: vscode.CancellationToken,
  ): Promise<number> {
    return estimateTokenCount(text, this.charsPerToken);
  }
}

/** Register the R4 language model provider and wire it to login/logout. */
export function registerR4LanguageModelProvider(
  context: vscode.ExtensionContext,
  getClient: () => GatewayClient | undefined,
  listLlmSourceConfigs: () => LlmSourceConfig[],
  getSourceLabel: () => string = () => "R4",
): R4LanguageModelProvider | undefined {
  if (typeof vscode.lm?.registerLanguageModelChatProvider !== "function") {
    return undefined;
  }
  const provider = new R4LanguageModelProvider(
    getClient,
    listLlmSourceConfigs,
    getSourceLabel,
  );
  context.subscriptions.push(
    vscode.lm.registerLanguageModelChatProvider(R4_LM_VENDOR, provider),
  );
  return provider;
}

/** Token usage in the form Copilot's chat reads: a "usage" JSON data part. */
function reportUsage(
  usage: StreamUsage | undefined,
  progress: vscode.Progress<vscode.LanguageModelResponsePart>,
): void {
  if (usage && typeof vscode.LanguageModelDataPart === "function") {
    const bytes = new TextEncoder().encode(JSON.stringify(usage));
    progress.report(new vscode.LanguageModelDataPart(bytes, "usage"));
  }
}

function toolChoiceFor(
  toolCount: number,
  mode: vscode.LanguageModelChatToolMode,
): "required" | "auto" | undefined {
  if (toolCount === 0) {
    return undefined;
  }
  return mode === vscode.LanguageModelChatToolMode.Required ? "required" : "auto";
}

/** Copilot shows only the message: say what to do about a refused login. */
function readableError(err: unknown): unknown {
  if (err instanceof GatewayError && err.status === 401) {
    return new Error("R4: the Gateway did not accept your login. Run R4: Login to Gateway.");
  }
  return err;
}

function cacheReasoningOnCancel(
  isThinkingModel: boolean,
  state: ResponseStreamState,
  cache: Map<string, ReasoningEntry>,
): void {
  if (!isThinkingModel || !state.accumulatedReasoning || state.emittedToolCallIds.length === 0) {
    return;
  }
  cacheStreamedReasoning(
    true,
    state.accumulatedReasoning,
    state.emittedToolCallIds,
    [],
    cache,
  );
}

function reportReplayMarker(
  state: ResponseStreamState,
  progress: vscode.Progress<vscode.LanguageModelResponsePart>,
): void {
  if (!state.accumulatedReasoning) {
    return;
  }
  const marker = createReplayMarkerPart({ reasoningText: state.accumulatedReasoning });
  if (marker) {
    progress.report(marker);
  }
}

function accumulateToolCalls(
  delta: StreamDelta,
  pending: Map<number, ToolCallAccumulator>,
  state: ResponseStreamState,
): void {
  if (!delta.tool_calls) {
    return;
  }
  for (const tc of delta.tool_calls) {
    const acc = pending.get(tc.index) ?? { id: "", name: "", args: "" };
    if (tc.id) {
      acc.id = tc.id;
    }
    if (tc.function?.name) {
      acc.name = tc.function.name;
    }
    if (tc.function?.arguments) {
      acc.args += tc.function.arguments;
    }
    pending.set(tc.index, acc);
  }
}

function emitToolCalls(
  pending: Map<number, ToolCallAccumulator>,
  progress: vscode.Progress<vscode.LanguageModelResponsePart>,
  state: ResponseStreamState,
): void {
  const indices = [...pending.keys()].sort((a, b) => a - b);
  for (const idx of indices) {
    const acc = pending.get(idx);
    if (!acc || !acc.name) {
      continue;
    }
    let input: object = {};
    if (acc.args) {
      try {
        input = JSON.parse(acc.args);
      } catch {
        input = {};
      }
    }
    const callId = acc.id || `call_${idx}`;
    state.emittedToolCallIds.push(callId);
    progress.report(new vscode.LanguageModelToolCallPart(callId, acc.name, input));
  }
}
