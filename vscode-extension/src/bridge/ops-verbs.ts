/**
 * The ops slash verbs the console owns (ADR-103 VP-4a): `/loops`, `/traces`,
 * `/provenance`, `/sweep`, `/research` reads, start and loop controls, and native `/mcp`
 * inventory, reads and toggles. Same bridge RPCs, same texts (`lib/ops-text.ts`);
 * the answer is an output card. `/traces list|show|
 * lineage|children` goes to the bridge's `/trace`, as the console sends it.
 * No vscode import.
 */

import * as ops from "../../../packages/r4-tui-v3/src/lib/ops-text";
import { splitSlashWords } from "../../../packages/r4-tui-v3/src/lib/source-add-args";
import type {
  ResearchLoopError,
  ResearchLoopPublicationResult,
  ResearchLoopStartedResult,
} from "../../../packages/r4-tui-v3/src/bridge/rpc-types.gen";

export type OutputLine = { kind: "info" | "error"; text: string };

export interface OpsDeps {
  request(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<unknown>;
  output(command: string, lines: OutputLine[]): void;
}

/** The console manifest's forwardVerbs for `traces` (the companion `/trace`). */
const TRACE_FORWARD = new Set(["list", "show", "lineage", "children"]);
const RESEARCH_LIST = new Set(["", "list", "ls"]);
const RESEARCH_CONTROLS = new Set(["stop", "pause", "resume"]);
const RESEARCH_STATUS_USAGE = "usage: /research status <loop_id>";
const RESEARCH_PUBLICATION_USAGE = "usage: /research publication <loop_id> <iteration>";
const RESEARCH_START_USAGE = "usage: /research start <goal> [--project <id>] [--max-iterations <n>] [--session <id>]";
const RESEARCH_START_FLAGS = new Map<string, "project_id" | "max_iterations" | "session">([
  ["--project", "project_id"],
  ["--max-iterations", "max_iterations"],
  ["--session", "session"],
]);
const MCP_HEALTH_USAGE = "usage: /mcp health <server>";
const MCP_TOOLS_USAGE = "usage: /mcp tools <server>";
const MCP_ENABLE_USAGE = "usage: /mcp enable <server>";
const MCP_DISABLE_USAGE = "usage: /mcp disable <server>";
const MCP_TOOL_LIMIT = 50;
const MCP_NAME_LIMIT = 120;
const MCP_DESCRIPTION_LIMIT = 240;

function errText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function words(args: string): string[] {
  return args.split("\t").join(" ").split(" ").filter(Boolean);
}

function researchStartIterations(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 1 && value <= 100 ? value : null;
}

function researchStartFlag(token: string, value: string | undefined): string | null {
  if (!RESEARCH_START_FLAGS.has(token)) return null;
  if (value === undefined || RESEARCH_START_FLAGS.has(value)) return `${token} needs a value`;
  return "";
}

/** The console's `/research start` grammar, using its bridge tool's argument names. */
function parseResearchStart(args: string): { params?: Record<string, unknown>; error?: string } {
  const parsed = splitSlashWords(args);
  if (parsed.unterminated) return { error: `research start: unterminated quote\n${RESEARCH_START_USAGE}` };
  const tokens = parsed.words.map((word) => word.value);
  const goal: string[] = [];
  const params: Record<string, unknown> = {};
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    const flagError = researchStartFlag(token, tokens[i + 1]);
    if (flagError) return { error: `research start: ${flagError}\n${RESEARCH_START_USAGE}` };
    const field = RESEARCH_START_FLAGS.get(token);
    if (!field) {
      goal.push(token);
      continue;
    }
    const value = tokens[i + 1]!;
    if (field === "max_iterations") {
      const iterations = researchStartIterations(value);
      if (iterations === null) {
        return { error: `research start: --max-iterations must be an integer from 1 to 100\n${RESEARCH_START_USAGE}` };
      }
      params[field] = iterations;
    } else {
      params[field] = value;
    }
    i += 1;
  }
  const researchGoal = goal.join(" ").trim();
  if (!researchGoal) return { error: RESEARCH_START_USAGE };
  return { params: { research_goal: researchGoal, ...params } };
}

type McpRow = Record<string, unknown>;
type McpHealth = { row?: McpRow; error?: string; note?: string };

function mcpText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function appendMcpField(parts: string[], label: string, value: unknown): void {
  const rendered = typeof value === "boolean" ? (value ? "yes" : "no") : mcpText(value);
  if (rendered) parts.push(`${label}: ${rendered}`);
}

function mcpServerId(server: McpRow): string {
  return mcpText(server.server_id) || mcpText(server.id);
}

function mcpVisibility(server: McpRow): string[] {
  if (server.agent_visible === true) return ["agent visible"];
  if (server.agent_visible === false) return ["declared only"];
  return [];
}

function mcpInventoryLine(server: McpRow, row?: McpRow): OutputLine {
  const name = mcpText(server.name) || mcpText(row?.server) || "(unnamed)";
  const parts = [`  ${name} — ${mcpText(server.status) || "unknown"}`];
  if (mcpText(server.source)) parts.push(mcpText(server.source));
  parts.push(...mcpVisibility(server));
  if (mcpText(server.type)) parts.push(mcpText(server.type));
  if (server.enabled === false) parts.push("disabled");
  if (server.enabled === true) parts.push("enabled");
  return { kind: "info", text: parts.join(" · ") };
}

function mcpHealthLine(health: McpHealth): OutputLine {
  if (health.error) return { kind: "error", text: `    health: unavailable — ${health.error}` };
  if (health.note) return { kind: "info", text: `    health: unavailable — ${health.note}` };
  const row = health.row ?? {};
  const state = row.healthy === true ? "healthy" : row.healthy === false ? "unavailable" : mcpText(row.status) || "unknown";
  const parts = [`    health: ${state}`];
  appendMcpField(parts, "status", row.status);
  appendMcpField(parts, "registry", row.registry_status);
  appendMcpField(parts, "checked", row.checked_at);
  return { kind: row.healthy === false ? "error" : "info", text: parts.join(" · ") };
}

function mcpHealthReadText(row: McpRow): string {
  const name = mcpText(row.server) || mcpText(row.server_id) || "(unnamed)";
  const healthy = row.healthy === true;
  const lines = [`${healthy ? "✓" : "✗"} ${name} — ${healthy ? "healthy" : "unhealthy"}`];
  for (const [label, key] of [["status", "status"], ["server_id", "server_id"], ["registry", "registry_status"], ["source", "source"], ["url", "url"], ["checked", "checked_at"]]) {
    const value = mcpText(row[key]);
    if (value) lines.push(`  ${label}: ${value}`);
  }
  return lines.join("\n");
}

function mcpBoundedText(value: unknown, limit: number): string {
  const text = mcpText(value).replace(/\s+/g, " ").trim();
  if (text.length <= limit) return text;
  return `${text.slice(0, limit - 1)}…`;
}

function publicationText(result: ResearchLoopPublicationResult): string {
  const publication = result.publication;
  return [
    `Publication ${String(publication.id ?? "")}`,
    `  Title: ${result.title}`,
    `  Status: ${String(publication.status ?? "")}`,
    `  Content URI: ${result.content_uri}`,
    "",
    result.body_md,
  ].join("\n");
}

function isResearchLoopError(result: unknown): result is ResearchLoopError {
  return typeof result === "object" && result !== null
    && (result as { type?: unknown }).type === "research_loop_error";
}

function isResearchLoopStarted(result: unknown): result is ResearchLoopStartedResult {
  if (typeof result !== "object" || result === null) return false;
  const value = result as { type?: unknown; loop_id?: unknown; runtime?: unknown };
  return value.type === "research_loop_started"
    && (typeof value.loop_id === "string" || value.loop_id === null)
    && typeof value.runtime === "string";
}

function publicationIteration(loopId: string, rawIteration: string, extra: string[]): number | null {
  if (!loopId || !/^\d+$/.test(rawIteration) || extra.length > 0) return null;
  const iteration = Number(rawIteration);
  return Number.isSafeInteger(iteration) ? iteration : null;
}

function mcpToolText(server: string, result: McpRow | null): string {
  if (!result || !Array.isArray(result.tools)) throw new Error("the bridge sent no MCP tool rows");
  if (result.tools.length === 0) return `MCP tools for ${server}: none`;
  const lines = result.tools.slice(0, MCP_TOOL_LIMIT).map((value) => {
    const row = value && typeof value === "object" && !Array.isArray(value) ? value as McpRow : null;
    if (!row || !mcpText(row.name).trim()) throw new Error("the bridge sent a malformed MCP tool row");
    const name = mcpBoundedText(row.name, MCP_NAME_LIMIT);
    const description = mcpBoundedText(row.description, MCP_DESCRIPTION_LIMIT);
    return `  • ${name}${description ? ` — ${description}` : ""}`;
  });
  if (result.tools.length > MCP_TOOL_LIMIT) {
    lines.push(`  … ${result.tools.length - MCP_TOOL_LIMIT} more tools not shown`);
  }
  return [`MCP tools for ${server} (${result.tools.length}):`, ...lines].join("\n");
}

/** One inventory row, including a probe error instead of dropping the row. */
function mcpServerLines(server: McpRow, health: McpHealth): OutputLine[] {
  const lines = [mcpInventoryLine(server, health.row)];
  for (const key of ["url", "description", "hint"]) {
    const value = mcpText(server[key]);
    if (value) lines.push({ kind: "info", text: `    ${value}` });
  }
  lines.push(mcpHealthLine(health));
  return lines;
}

export class OpsVerbs {
  constructor(private readonly deps: OpsDeps) {}

  /** Run one verb: its text, or the failure in the console's `<verb>: …` form. */
  private async card(verb: string, command: string, text: () => Promise<string>): Promise<void> {
    try {
      this.deps.output(command, [{ kind: "info", text: await text() }]);
    } catch (error) {
      this.deps.output(command, [{ kind: "error", text: `${verb}: ${errText(error)}` }]);
    }
  }

  private usage(command: string, text: string): void {
    this.deps.output(command, [{ kind: "error", text }]);
  }

  /** `/loops [list|status|stop|pause|resume <id>|detail <id>]`. */
  async loops(args: string): Promise<void> {
    const [raw = "list", loopId = ""] = words(args);
    const sub = raw.toLowerCase();
    const command = `/loops ${args.trim()}`.trim();
    if (sub === "list") return this.card("loops", command, async () => ops.loopsListText(await this.deps.request("loops.list", {}, 15_000)));
    if (!ops.LOOPS_CONTROL_VERBS.has(sub) && sub !== "detail") return this.usage(command, ops.LOOPS_UNKNOWN);
    if (!loopId) return this.usage(command, `usage: /loops ${sub} <loop-id>`);
    if (sub === "detail") return this.card("loops", command, async () => ops.keyValueText(`loop ${loopId}`, await this.deps.request("research_loop.status", { loop_id: loopId }, 15_000)));
    return this.card("loops", command, async () => ops.loopControlText(loopId, sub, await this.deps.request(`loops.${sub}`, { loop_id: loopId }, 15_000)));
  }

  /** `/research` reads, start and controls use the bridge RPCs and shared ops text. */
  async research(args: string): Promise<void> {
    const [raw = "", loopId = "", rawIteration = "", ...extra] = words(args);
    const verb = raw.toLowerCase();
    const command = `/research ${args.trim()}`.trim();
    if (verb === "start") return this.researchStart(command, args.trim().slice(raw.length).trim());
    if (RESEARCH_CONTROLS.has(verb)) return this.researchControl(command, verb, loopId, [rawIteration, ...extra].filter(Boolean));
    return this.researchRead(command, verb, loopId, rawIteration, extra);
  }

  private async researchRead(command: string, verb: string, loopId: string, rawIteration: string, extra: string[]): Promise<void> {
    if (RESEARCH_LIST.has(verb)) {
      return this.card("research", command, async () => ops.loopsListText(await this.deps.request("research_loop.list", {}, 15_000)));
    }
    if (verb === "publication") {
      const iteration = publicationIteration(loopId, rawIteration, extra);
      if (iteration === null) return this.usage(command, RESEARCH_PUBLICATION_USAGE);
      return this.researchPublication(command, loopId, iteration);
    }
    if (!loopId) return this.usage(command, RESEARCH_STATUS_USAGE);
    return this.card("research", command, async () => ops.keyValueText(`loop ${loopId}`, await this.deps.request("research_loop.status", { loop_id: loopId }, 15_000)));
  }

  private async researchStart(command: string, args: string): Promise<void> {
    const parsed = parseResearchStart(args);
    if (!parsed.params) return this.deps.output(command, [{ kind: "error", text: parsed.error ?? RESEARCH_START_USAGE }]);
    try {
      const result = await this.deps.request("research_loop.start", parsed.params, 15_000);
      if (isResearchLoopError(result)) {
        this.deps.output(command, [{ kind: "error", text: `research start: ${result.message}` }]);
        return;
      }
      if (!isResearchLoopStarted(result)) {
        this.deps.output(command, [{ kind: "error", text: "research start: invalid research_loop.start response" }]);
        return;
      }
      this.deps.output(command, [{
        kind: "info",
        text: `research loop started: ${result.loop_id ?? "?"} (runtime: ${result.runtime})`,
      }]);
    } catch (error) {
      this.deps.output(command, [{ kind: "error", text: `research start: ${errText(error)}` }]);
    }
  }

  private async researchControl(command: string, verb: string, loopId: string, extra: string[]): Promise<void> {
    if (!loopId || extra.length > 0) return this.usage(command, `usage: /research ${verb} <loop_id>`);
    return this.card(`research ${verb}`, command, async () => ops.keyValueText(
      `loop ${loopId}`,
      await this.deps.request(`loops.${verb}`, { loop_id: loopId }, 15_000),
    ));
  }

  private async researchPublication(command: string, loopId: string, iteration: number): Promise<void> {
    try {
      const result = await this.deps.request("research_loop.publication", { loop_id: loopId, iteration }, 15_000);
      if (isResearchLoopError(result)) {
        this.deps.output(command, [{ kind: "error", text: `research: ${result.message}` }]);
        return;
      }
      this.deps.output(command, [{ kind: "info", text: publicationText(result as ResearchLoopPublicationResult) }]);
    } catch (error) {
      this.deps.output(command, [{ kind: "error", text: `research: ${errText(error)}` }]);
    }
  }

  /** Bare `/mcp`: inventory plus a best-effort health probe for each registered row. */
  async mcp(): Promise<void> {
    const command = "/mcp";
    try {
      const result = (await this.deps.request("list_mcp_servers", {}, 15_000)) as McpRow | null;
      const rawServers = result && Array.isArray(result.servers) ? result.servers : null;
      if (!rawServers) throw new Error("the bridge sent no MCP server rows");
      if (rawServers.length === 0) {
        this.deps.output(command, [{ kind: "info", text: "MCP: no servers registered on this gateway or declared locally" }]);
        return;
      }
      const servers = rawServers.map((row) => row && typeof row === "object" && !Array.isArray(row) ? row as McpRow : {});
      const health = await Promise.all(servers.map((server) => this.mcpHealth(server)));
      const lines = servers.flatMap((server, index) => mcpServerLines(server, health[index] ?? {}));
      this.deps.output(command, [{ kind: "info", text: `MCP servers (${servers.length}):` }, ...lines]);
    } catch (error) {
      this.deps.output(command, [{ kind: "error", text: `mcp: ${errText(error)}` }]);
    }
  }

  private async mcpHealth(server: McpRow): Promise<McpHealth> {
    if (server.agent_visible === false) return { note: "declared-only server has no server_id" };
    const serverId = mcpServerId(server);
    if (!serverId) return { error: "no server id" };
    try {
      const result = await this.deps.request("mcp_server_health", { server_id: serverId }, 15_000);
      if (!result || typeof result !== "object" || Array.isArray(result)) return { error: "malformed health response" };
      return { row: result as McpRow };
    } catch (error) {
      return { error: errText(error) };
    }
  }

  /** `/mcp health <server>` reads one live registry health row. */
  async mcpHealthRead(args: string): Promise<void> {
    const server = args.trim();
    const command = `/mcp health ${args}`.trim();
    if (!server) return this.deps.output(command, [{ kind: "info", text: MCP_HEALTH_USAGE }]);
    await this.card("mcp health", command, async () => {
      const result = await this.deps.request("mcp_server_health", { server_id: server }, 15_000);
      if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("the bridge sent no MCP health row");
      return mcpHealthReadText(result as McpRow);
    });
  }

  /** `/mcp tools <server>` reads a bounded, descriptive tool inventory. */
  async mcpTools(args: string): Promise<void> {
    const server = args.trim();
    const command = `/mcp tools ${args}`.trim();
    if (!server) return this.deps.output(command, [{ kind: "info", text: MCP_TOOLS_USAGE }]);
    await this.card("mcp tools", command, async () => {
      const result = await this.deps.request("list_mcp_tools", { server }, 15_000);
      return mcpToolText(server, result && typeof result === "object" && !Array.isArray(result) ? result as McpRow : null);
    });
  }

  /** `/mcp enable|disable <server>` changes only the user's existing entry. */
  async mcpToggle(on: boolean, args: string): Promise<void> {
    const verb = on ? "enable" : "disable";
    const command = `/mcp ${verb} ${args}`.trim();
    const names = words(args);
    if (names.length !== 1) {
      return this.deps.output(command, [{ kind: "info", text: on ? MCP_ENABLE_USAGE : MCP_DISABLE_USAGE }]);
    }
    const name = names[0];
    await this.card(`mcp ${verb}`, command, async () => {
      const result = await this.deps.request("set_mcp_server_enabled", { name, enabled: on }, 15_000);
      return ops.mcpToggledText(name, on, result);
    });
  }

  /** `/traces get <trace-id> | execution <execution-id> | <job-id> | list|show|lineage|children …`. */
  async traces(args: string): Promise<void> {
    const [sub = "", arg = ""] = words(args);
    const command = `/traces ${args.trim()}`.trim();
    if (!sub) return this.usage(command, ops.TRACES_USAGE);
    if (TRACE_FORWARD.has(sub)) return this.forwardTrace(command, args.trim());
    if (sub === "execution") {
      if (!arg) return this.usage(command, "usage: /traces execution <execution-id>");
      return this.card("traces", command, async () => ops.tracesExecutionText(arg, await this.deps.request("traces.execution", { execution_id: arg }, 15_000)));
    }
    if (sub !== "get") return this.card("traces", command, async () => ops.tracesJobText(sub, await this.deps.request("traces.job", { job_id: sub }, 15_000)));
    if (!arg) return this.usage(command, "usage: /traces get <trace-id>");
    return this.card("traces", command, async () => ops.traceGetText(arg, await this.deps.request("traces.get", { trace_id: arg }, 15_000)));
  }

  /** The companion's `/trace` answers these; its lines become the card. */
  private async forwardTrace(command: string, args: string): Promise<void> {
    await this.card("traces", command, async () => {
      const result = (await this.deps.request("dispatch_slash_command", { command: "/trace " + args }, 60_000)) as { output?: unknown };
      const lines = Array.isArray(result?.output) ? result.output.map((o) => String((o as { text?: unknown })?.text ?? o ?? "")) : [];
      return lines.filter(Boolean).join("\n") || "(no output)";
    });
  }

  /** `/provenance <job-id> [lineage]`. */
  async provenance(args: string): Promise<void> {
    const [jobId = "", raw = ""] = words(args);
    const mode = raw.toLowerCase();
    const command = `/provenance ${args.trim()}`.trim();
    if (!jobId) return this.usage(command, ops.PROVENANCE_USAGE);
    if (mode && mode !== "lineage") return this.usage(command, `provenance: unknown mode '${mode}' (use 'lineage')`);
    if (mode) return this.card("provenance", command, async () => ops.provenanceLineageText(jobId, await this.deps.request("provenance.lineage", { job_id: jobId }, 15_000)));
    return this.card("provenance", command, async () => ops.provenanceJobText(jobId, await this.deps.request("provenance.job", { job_id: jobId }, 15_000)));
  }

  /** `/sweep [list|preview <name>]`; anything else prints the help. */
  async sweep(args: string): Promise<void> {
    const [raw = "", name = ""] = words(args);
    const verb = raw.toLowerCase();
    const command = `/sweep ${args.trim()}`.trim();
    if (verb === "" || verb === "list") return this.card("sweep list failed", command, async () => ops.sweepListText(await this.deps.request("sweep.templates", {}, 15_000)));
    if (verb !== "preview") return this.deps.output(command, [{ kind: "info", text: ops.SWEEP_HELP }]);
    if (!name) return this.usage(command, ops.SWEEP_PREVIEW_USAGE);
    return this.card("sweep preview failed", command, async () => ops.sweepPreviewText(name, await this.deps.request("sweep.preview", { name }, 15_000)));
  }
}
