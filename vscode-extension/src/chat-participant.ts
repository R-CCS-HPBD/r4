/**
 * R4 Chat Participant - registers @r4 in VS Code Chat.
 *
 * Agent-Engine integration (B2):
 *  - AgentEngine owns the agentic loop (LLM > tools > execute > feedback)
 *  - chat-participant renders ONE response (B4: single-render invariant)
 *  - Plan mode state machine (B6)
 *  - Capability prompt merging (B5)
 *  - Token usage (B13), follow-up suggestions (B14)
 *  - Clickable tool-call anchors (B15)
 */

import * as vscode from "vscode";
import {
  GatewayClient,
  GatewayError,
  type ChatMessage,
  type Endpoint,
} from "./gateway-client";
import {
  getCompanionCapabilities,
  getCompanionSystemPrompt,
} from "./views/companion";
import { AgentEngine, type AgentTurnConfig } from "./agent-engine";

const PARTICIPANT_ID = "r4.chat";

/** VS Code's chat UI shows "Generating..." during streaming. stream.progress() replaces it. */
function setProgress(stream: vscode.ChatResponseStream, msg: string): void {
  stream.progress(msg || "");
}

// >-- Plan mode helpers ----------------------------------------------------

/** Build the plan-mode system prompt (B5/B6). */
export function planModeSystemPrompt(): string {
  return (
    "You are a Research Agent. The user is asking you to perform a plan of work. " +
    "Output a concise, numbered plan with at most 3-4 steps. " +
    "At the end of your plan, add the following line exactly (do not modify it):\n\n" +
    "### USER_ACTION_REQUIRED\n" +
    "Reply " + String.fromCharCode(34) + "yes" + String.fromCharCode(34) + " to proceed with this plan, or " + String.fromCharCode(34) + "no" + String.fromCharCode(34) + " to suggest changes."
  );
}

/** Build the plan-mode footer shown after a plan turn (B4). */
export function planModeFooter(): string {
  return "### Plan Ready\n\n" +
    "Reply " + String.fromCharCode(34) + "yes" + String.fromCharCode(34) + " to proceed with the plan or " + String.fromCharCode(34) + "no" + String.fromCharCode(34) + " to suggest changes.";
}

// >-- Plan-state resolution ------------------------------------------------

/**
 * Resolve plan-state: computes whether a plan override is needed and
 * whether tool calls should be enabled. Shared between handleChat and runCompanionChat.
 *
 * Exported for plan-mode state machine testing.
 */
export function resolvePlanState(interactionMode: string | undefined, planModeState: any): {
  planOverride: string | undefined;
  enableToolCalls: boolean;
} {
  let planOverride: string | undefined;
  let enableToolCalls = true;

  if (interactionMode === "plan") {
    const ps = planModeState;
    if (ps && ps.awaiting_confirmation) {
      planOverride = planModeSystemPrompt();
      enableToolCalls = false;
    } else {
      enableToolCalls = false;
    }
  }

  return { planOverride, enableToolCalls };
}

// >-- Pure helpers (exported for tests) --------------------------------------

/** The vendor id of the R4 models in the picker (lm-provider's R4_LM_VENDOR). */
const R4_VENDOR = "r4";
const MAX_OPEN_FILE_CHARS = 20_000;

/** The server behind a turn and the model name it knows. */
export interface ModelRoute {
  client: GatewayClient;
  model: string;
}

/** A markdown table; `|` and line breaks inside a cell are made safe. */
export function markdownTable(headers: string[], rows: unknown[][]): string {
  const cell = (value: unknown) =>
    String(value ?? "").replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ") || "\u2014";
  const line = (cells: unknown[]) => `| ${cells.map(cell).join(" | ")} |\n`;
  return line(headers) + line(headers.map(() => "---")) + rows.map(line).join("");
}

/** Earlier turns of this chat as messages. */
export function historyMessages(history: vscode.ChatContext["history"]): ChatMessage[] {
  const messages: ChatMessage[] = [];
  for (const turn of history) {
    if (turn instanceof vscode.ChatRequestTurn) {
      messages.push({ role: "user", content: turn.prompt });
      continue;
    }
    const text = turn.response
      .map((part) => (part instanceof vscode.ChatResponseMarkdownPart ? part.value.value : ""))
      .join("");
    if (text) {
      messages.push({ role: "assistant", content: text });
    }
  }
  return messages;
}

/** The `/stats` text: a rough count (4 characters a token) against the window. */
export function statsText(
  messages: ChatMessage[],
  model: { name: string; maxInputTokens: number } | undefined,
): string {
  const tokens = Math.ceil(messages.reduce((sum, m) => sum + m.content.length, 0) / 4);
  const lines = [
    "### Chat size\n",
    `- Messages: ${messages.length}`,
    `- Estimated tokens: ${tokens.toLocaleString()} (about 4 characters a token)`,
  ];
  if (model?.maxInputTokens) {
    const percent = ((tokens / model.maxInputTokens) * 100).toFixed(1);
    lines.push(
      `- Input window of ${model.name}: ${model.maxInputTokens.toLocaleString()} tokens (${percent}% used)`,
    );
  }
  return lines.join("\n") + "\n";
}

function firstReadyModel(endpoints: Endpoint[]): string {
  return endpoints.find((ep) => ep.status?.toLowerCase() === "ready")?.model ?? "";
}

// >-- Session state --------------------------------------------------------

interface R4SessionState {
  interaction_mode?: "plan" | "normal";
  plan_mode_state?: { awaiting_confirmation: boolean; plan_text?: string };
  auto_approve_tools?: boolean;
  /** Selected model for chat turns (B20.1) */
  selected_model?: string;
}

// >-- Main class -----------------------------------------------------------

export class R4ChatParticipant implements vscode.Disposable {
  private readonly disposables: vscode.Disposable[] = [];
  /** Stores the last agent turn result for B15 detail view. */
  private _lastResult: import("./agent-engine").AgentTurnResult | null = null;
  private sessionState: R4SessionState = {};
  /** Tools the user allowed for the rest of this window. */
  private readonly allowedTools = new Set<string>();

  constructor(
    private readonly getClient: () => GatewayClient | undefined,
    extensionUri: vscode.Uri,
    /** The source and model name behind an R4 entry of the model picker. */
    private readonly routePickerModel: (
      pickerId: string,
    ) => { client: GatewayClient | undefined; modelId: string } | undefined,
  ) {
    const participant = vscode.chat.createChatParticipant(
      PARTICIPANT_ID,
      this.handleRequest.bind(this),
    );
    participant.iconPath = vscode.Uri.joinPath(extensionUri, "resources", "r4-icon.svg");
    this.disposables.push(participant);
  }

  /** Commands that print one list or ask one question. */
  private readonly listings: Record<
    string,
    (client: GatewayClient, stream: vscode.ChatResponseStream) => Promise<vscode.ChatResult>
  > = {
    models: (client, stream) => this.handleModels(client, stream),
    endpoints: (client, stream) => this.handleEndpoints(client, stream),
    jobs: (client, stream) => this.handleJobs(client, stream),
    tools: (client, stream) => this.handleTools(client, stream),
    workflows: (client, stream) => this.handleWorkflows(client, stream),
    model: (client, stream) => this.handleModelPicker(client, stream),
  };

  /** Commands that read this chat, and the chat itself. */
  private handleTurnCommand(
    client: GatewayClient,
    request: vscode.ChatRequest,
    context: vscode.ChatContext,
    stream: vscode.ChatResponseStream,
    token: vscode.CancellationToken,
  ): Promise<vscode.ChatResult> {
    switch (request.command) {
      case "companion":
        return this.handleCompanion(client, request, context, stream, token);
      case "stats":
        return this.handleStats(request, context, stream);
      case "history":
        return this.handleHistorySearch(request, context, stream);
      default:
        return this.handleChat(client, request, context, stream, token);
    }
  }

  // >-- Main request handler -----------------------------------------

  private async handleRequest(
    request: vscode.ChatRequest,
    context: vscode.ChatContext,
    stream: vscode.ChatResponseStream,
    token: vscode.CancellationToken,
  ): Promise<vscode.ChatResult> {
    const client = this.getClient();
    if (!client) {
      stream.markdown(
        "R4 Gateway is not configured. Run **R4: Login to Gateway** first.",
      );
      return {};
    }

    try {
      const listing = this.listings[request.command ?? ""];
      if (listing) {
        return await listing(client, stream);
      }
      return await this.handleTurnCommand(client, request, context, stream, token);
    } catch (err) {
      return this.handleError(err, stream);
    }
  }

  // >-- Chat -----------------------------------------------------------

  private async handleChat(
    client: GatewayClient,
    request: vscode.ChatRequest,
    context: vscode.ChatContext,
    stream: vscode.ChatResponseStream,
    token: vscode.CancellationToken,
  ): Promise<vscode.ChatResult> {
    const { files, context: openFiles } = this.openFiles();
    if (files.length > 0) {
      stream.progress(`Reading ${files.length} open file(s)...`);
    }
    return this.runTurn(client, request, stream, token, {
      messages: [...historyMessages(context.history), { role: "user", content: request.prompt }],
      context: openFiles,
    });
  }

  /** The model of a turn: `/model`, then an R4 model in VS Code's picker, then
   * r4.defaultModel, then the first ready endpoint. */
  private async resolveModel(
    client: GatewayClient,
    request: vscode.ChatRequest,
  ): Promise<ModelRoute> {
    if (this.sessionState.selected_model) {
      return { client, model: this.sessionState.selected_model };
    }
    const picked =
      request.model?.vendor === R4_VENDOR ? this.routePickerModel(request.model.id) : undefined;
    if (picked?.client) {
      return { client: picked.client, model: picked.modelId };
    }
    const configured = vscode.workspace.getConfiguration("r4").get<string>("defaultModel", "");
    return { client, model: configured || firstReadyModel(await client.listEndpoints()) };
  }

  /** Ask before a tool that may change something runs. */
  private async approveTool(
    tool: string,
    args: Record<string, unknown>,
  ): Promise<boolean> {
    if (this.allowedTools.has(tool)) {
      return true;
    }
    const always = "Always in This Window";
    const choice = await vscode.window.showWarningMessage(
      `R4: let the model run "${tool}"?`,
      { modal: true, detail: JSON.stringify(args, null, 2).slice(0, 2_000) },
      "Run",
      always,
    );
    if (choice === always) {
      this.allowedTools.add(tool);
    }
    return choice === "Run" || choice === always;
  }

  /** One agent turn, rendered once. */
  private async runTurn(
    activeClient: GatewayClient,
    request: vscode.ChatRequest,
    stream: vscode.ChatResponseStream,
    token: vscode.CancellationToken,
    turn: { messages: ChatMessage[]; context?: string[] },
  ): Promise<vscode.ChatResult> {
    const { client, model } = await this.resolveModel(activeClient, request);
    if (!model) {
      stream.markdown("No ready endpoint. Start one first, or pick an R4 model.\n\n");
      stream.button({ command: "r4.endpointUp", title: "$(play) Provision Endpoint" });
      return {};
    }
    setProgress(stream, `R4 is working with ${model}...`);

    const planState = resolvePlanState(
      this.sessionState.interaction_mode,
      this.sessionState.plan_mode_state,
    );
    // A public source has no tool list; the turn then runs on text alone.
    const tools = client.isPublic() ? [] : await client.listMCPTools().catch(() => []);
    const engine = new AgentEngine(
      client,
      undefined,
      tools,
      [],
      false,
      (toolName) => stream.progress("Executing " + toolName + "..."),
      (toolName, success) => stream.progress((success ? "Done: " : "Error: ") + toolName),
      (toolName, args) => this.approveTool(toolName, args),
    );
    const config: AgentTurnConfig = {
      messages: turn.messages,
      model,
      enableToolCalls: planState.enableToolCalls && !client.isPublic(),
      mode: planState.planOverride ? "plan" : "normal",
      autoApprove: this.sessionState.auto_approve_tools ?? false,
      context: [...(turn.context ?? []), ...(planState.planOverride ? [planState.planOverride] : [])],
    };
    const result = await engine.runTurn(config, token, stream);
    this._lastResult = result;
    this.renderResult(result, stream);
    if (planState.planOverride) {
      stream.markdown("\n\n" + planModeFooter());
    }
    return {};
  }

  /** The answer, the tools it used and the token count. */
  private renderResult(
    result: import("./agent-engine").AgentTurnResult,
    stream: vscode.ChatResponseStream,
  ): void {
    stream.markdown(result.content || "*The model returned no text.*");
    const tools = new Map(result.toolCalls.map((tc) => [tc.toolName, tc.success]));
    if (tools.size > 0) {
      const links = new vscode.MarkdownString(
        "\n\n" +
          [...tools]
            .map(([name, ok]) => {
              const args = encodeURIComponent(JSON.stringify([name]));
              return `[${ok ? "\u2705" : "\u274c"} ${name}](command:r4.agent.viewToolCall?${args})`;
            })
            .join(" \u00b7 "),
      );
      links.isTrusted = { enabledCommands: ["r4.agent.viewToolCall"] };
      stream.markdown(links);
    }
    if (result.usage) {
      const { prompt_tokens, completion_tokens, total_tokens } = result.usage;
      stream.markdown(
        `\n\n> Token usage: ${prompt_tokens.toLocaleString()} prompt, ` +
          `${completion_tokens.toLocaleString()} completion, ${total_tokens.toLocaleString()} total.`,
      );
    }
  }

  // >-- /companion -----------------------------------------------------

  private async handleCompanion(
    client: GatewayClient,
    request: vscode.ChatRequest,
    context: vscode.ChatContext,
    stream: vscode.ChatResponseStream,
    token: vscode.CancellationToken,
  ): Promise<vscode.ChatResult> {
    const prompt = request.prompt.trim();
    if (!prompt) {
      stream.markdown("### Research Companion\n\n");
      stream.markdown("Use " + String.fromCharCode(96) + "/companion <capability> <question>" + String.fromCharCode(96) + " to start...\n\n");
      stream.markdown(
        markdownTable(
          ["Capability", "Description"],
          getCompanionCapabilities().map((cap) => ["`" + cap.id + "`", cap.description]),
        ),
      );
      return {};
    }

    const spaceIdx = prompt.indexOf(" ");
    const capabilityId = spaceIdx > 0 ? prompt.slice(0, spaceIdx) : prompt;
    const known = getCompanionSystemPrompt(capabilityId);
    const question = known ? prompt.slice(capabilityId.length).trim() : prompt;
    if (!question) {
      stream.markdown(
        "Add your question: `/companion " + capabilityId + " <question>`.\n",
      );
      return {};
    }
    const systemPrompt =
      known ??
      "You are a research companion — an AI assistant specialized in " +
        "helping HPC researchers with literature review, data analysis, " +
        "experiment design, code review, and cluster job management. " +
        "Provide thorough, scientifically rigorous responses.";
    return this.runTurn(client, request, stream, token, {
      messages: [
        { role: "system", content: systemPrompt },
        ...historyMessages(context.history),
        { role: "user", content: question },
      ],
    });
  }

  // >-- /models --------------------------------------------------------

  private async handleModels(
    client: GatewayClient, stream: vscode.ChatResponseStream,
  ): Promise<vscode.ChatResult> {
    const models = await client.listModels();
    if (models.length === 0) {
      stream.markdown("No models found in the UMRS registry.");
      return {};
    }
    stream.markdown("### Available Models\n\n");
    stream.markdown(
      markdownTable(["Name", "Scope", "Type"], models.map((m) => [m.name, m.scope, m.model_type])),
    );
    return {};
  }

  // >-- /endpoints -----------------------------------------------------

  private async handleEndpoints(
    client: GatewayClient, stream: vscode.ChatResponseStream,
  ): Promise<vscode.ChatResult> {
    const endpoints = await client.listEndpoints();
    if (endpoints.length === 0) {
      stream.markdown("No endpoints registered.");
      return {};
    }
    stream.markdown("### Active Endpoints\n\n");
    stream.markdown(
      markdownTable(
        ["Job ID", "Model", "Status"],
        endpoints.map((ep) => [ep.job_id, ep.model, ep.status]),
      ),
    );
    return {};
  }

  // >-- /jobs --------------------------------------------------------

  private async handleJobs(
    client: GatewayClient, stream: vscode.ChatResponseStream,
  ): Promise<vscode.ChatResult> {
    const jobs = await client.listJobs();
    if (jobs.length === 0) {
      stream.markdown("No jobs found.");
      return {};
    }
    stream.markdown("### Recent Jobs\n\n");
    stream.markdown(
      markdownTable(
        ["Job ID", "Status", "Type"],
        jobs.slice(0, 10).map((j) => [j.id, j.status, j.type]),
      ),
    );
    return {};
  }

  // >-- /tools -------------------------------------------------------

  private async handleTools(
    client: GatewayClient, stream: vscode.ChatResponseStream,
  ): Promise<vscode.ChatResult> {
    const tools = await client.listMCPTools();
    if (tools.length === 0) {
      stream.markdown("No MCP tools registered.");
      return {};
    }
    stream.markdown("### MCP Tools\n\n");
    stream.markdown(
      markdownTable(["Name", "Description"], tools.map((t) => [t.name, t.description])),
    );
    return {};
  }

  // >-- /workflows ---------------------------------------------------

  private async handleWorkflows(
    client: GatewayClient, stream: vscode.ChatResponseStream,
  ): Promise<vscode.ChatResult> {
    const workflows = await client.listWorkflows();
    if (workflows.length === 0) {
      stream.markdown("No workflows registered.");
      return {};
    }
    stream.markdown("### Workflows\n\n");
    stream.markdown(
      markdownTable(
        ["Name", "Description", "Tags"],
        workflows.map((w) => [w.name, w.description, w.tags?.join(", ")]),
      ),
    );
    return {};
  }

  // >-- /stats -------------------------------------------------------

  private async handleStats(
    request: vscode.ChatRequest,
    context: vscode.ChatContext,
    stream: vscode.ChatResponseStream,
  ): Promise<vscode.ChatResult> {
    stream.markdown(statsText(historyMessages(context.history), request.model));
    return {};
  }

  // >-- Error handling -----------------------------------------------

  private handleError(err: unknown, stream: vscode.ChatResponseStream): vscode.ChatResult {
    if (err instanceof GatewayError) {
      if (err.status === 401) {
        stream.markdown("**Authentication failed.** Run **R4: Login to Gateway**.");
      } else if (err.status === 503) {
        stream.markdown("**No active endpoint.** Run **R4: Provision Endpoint** first.");
      } else {
        stream.markdown("**Gateway error " + err.status + "**: " + err.message);
      }
    } else if (err instanceof Error && err.name === "AbortError") {
      stream.markdown("*Request cancelled.*");
    } else {
      stream.markdown("**Error**: " + (err instanceof Error ? err.message : String(err)));
    }
    return {};
  }

  /** Handles tool-call anchor/command-clicks (B15). */
  async handleToolCallDetail(toolName: string): Promise<void> {
    const last = this._lastResult;
    if (!last) {
      vscode.window.showInformationMessage(toolName + " — no recent agent result.");
      return;
    }
    const info = last.toolCalls.find((tc) => tc.toolName === toolName);
    const details = info
      ? (info.success ? "Success" : "Failed: " + (info.error || "unknown"))
      : "No tool call record found.";
    vscode.window.showInformationMessage(toolName + " — " + details);
  }


  // >-- B20.1 In-chat model picker ---------------------------------------

  private async handleModelPicker(
    client: GatewayClient, stream: vscode.ChatResponseStream,
  ): Promise<vscode.ChatResult> {
    stream.progress("Loading models...");
    const models = await client.listModels();
    if (models.length === 0) {
      stream.markdown("No models found in the registry.");
      return {};
    }
    const modelNames = models.map(m => m.name);
    const selected = await vscode.window.showQuickPick(modelNames, {
      placeHolder: "Select a model to use for the next turn",
    });
    if (!selected) {
      stream.markdown("Model selection cancelled.");
      return {};
    }
    this.sessionState.selected_model = selected;
    stream.markdown("Selected model: **" + selected + "**. @r4 uses it until you choose another with `/model`.");
    return {};
  }

  // >-- B20.3 Chat history search ----------------------------------------

  private async handleHistorySearch(
    request: vscode.ChatRequest,
    context: vscode.ChatContext, stream: vscode.ChatResponseStream,
  ): Promise<vscode.ChatResult> {
    const query = request.prompt.trim().toLowerCase();
    if (!query) {
      stream.markdown("Usage: `/history <query>` to search chat history.");
      return {};
    }

    const results = historyMessages(context.history).filter((m) =>
      m.content.toLowerCase().includes(query),
    );

    if (results.length === 0) {
      stream.markdown("No history matches found for: **" + query + "**.");
      return {};
    }

    stream.markdown("### History Results\n\nFound " + results.length + " match" + (results.length === 1 ? "" : "es") + ":\n\n");

    for (const [i, result] of results.entries()) {
      const source = result.role === "user" ? "\ud83d\udc64 You" : "\ud83e\udde0 Agent";
      const cut = result.content.length > 300 ? "..." : "";
      const preview = result.content.slice(0, 300) + cut;
      stream.markdown("**" + (i + 1) + ". " + source + "**\n\n");
      stream.markdown("```\n" + preview + "\n```\n\n");
    }

    return {};
  }

  // >-- B20.4 Multi-file context from open tabs --------------------------

  /** The files visible in the editor, each cut to a bounded size. */
  private openFiles(): { files: string[]; context: string[] } {
    const documents = vscode.window.visibleTextEditors
      .map((editor) => editor.document)
      .filter((doc) => doc.uri.scheme === "file" && doc.getText().trim().length > 0);
    return {
      files: documents.map((doc) => doc.fileName),
      context: documents.map((doc) => {
        const text = doc.getText();
        const cut = text.length > MAX_OPEN_FILE_CHARS ? "\n[file cut here]" : "";
        return `--- OPEN FILE: ${doc.fileName} ---\n${text.slice(0, MAX_OPEN_FILE_CHARS)}${cut}`;
      }),
    };
  }

  dispose(): void { for (const d of this.disposables) { d.dispose(); } }
}
