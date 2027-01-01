/**
 * MCP tree view — sidebar panel for browsing MCP servers and tools,
 * and invoking tools via Gateway /gw/mcp/*.
 */

import * as vscode from "vscode";
import {
  GatewayClient,
  type MCPServer,
  type MCPTool,
} from "../gateway-client";
import { applyRow, loadFailed, namedErrorRow, type LoadListener, type ServerNamer } from "./row-item";
import { mcpAppsTooltip, mcpServerRow, spokenRow, type RowSpec } from "./tree-rows";

export type McpAppsState = "disconnected" | "connecting" | "active";

type MCPTreeItem = MCPServerItem | MCPToolItem | McpAppsStatusItem;

export class MCPTreeProvider
  implements vscode.TreeDataProvider<MCPTreeItem>, vscode.Disposable
{
  private readonly _onDidChange = new vscode.EventEmitter<MCPTreeItem | undefined>();
  readonly onDidChangeTreeData = this._onDidChange.event;
  private servers: MCPServer[] = [];
  private standaloneTools: MCPTool[] = [];
  private mcpAppsState: McpAppsState = "disconnected";
  private mcpAppsUrl?: string;

  constructor(
    private readonly getClient: () => GatewayClient | undefined,
    /** Told how each load ended, so the status bar item follows the list. */
    private readonly onLoad?: LoadListener,
    /** Names the server in use for the row of a list that could not be loaded. */
    private readonly where?: ServerNamer,
  ) {}

  getTreeItem(element: MCPTreeItem): vscode.TreeItem {
    if (element instanceof McpAppsStatusItem) {
      const item = new vscode.TreeItem(
        "MCP Apps",
        vscode.TreeItemCollapsibleState.None,
      );
      item.description = element.state === "active"
        ? element.url ? `active · ${new URL(element.url).hostname}` : "active"
        : element.state;
      item.iconPath = new vscode.ThemeIcon(
        element.state === "active" ? "plug" : element.state === "connecting" ? "sync~spin" : "unplug",
      );
      item.contextValue = `mcp-apps-${element.state}`;
      item.tooltip = mcpAppsTooltip(element.state, element.url);
      item.accessibilityInformation = { label: spokenRow("MCP Apps", String(item.description), "press Enter to connect") };
      item.command = {
        command: "r4.activateMcpApps",
        title: "Activate MCP Apps",
      };
      return item;
    }
    return element;
  }

  async getChildren(element?: MCPTreeItem): Promise<MCPTreeItem[]> {
    const client = this.getClient();
    if (!client) {
      // Signed out: no row; the view's welcome ("Sign in to R4", package.json
      // viewsWelcome) is shown instead, with the button that signs in.
      return [];
    }

    // Public sources have no MCP control plane. Show an intentional placeholder
    // rather than surfacing a 404 from the missing /gw/mcp/* routes.
    if (client.isPublic()) {
      return [
        new MCPServerItem(
          "Not available for public sources",
          "MCP requires a platform (UMRS gateway) source",
          "mcp-unavailable",
          [],
        ),
      ];
    }

    if (!element) return this.rootItems(client);
    // Children of a server: its tools
    return element instanceof MCPServerItem ? element.tools.map((t) => new MCPToolItem(t)) : [];
  }

  /** Root level: the MCP Apps status first, then the servers, then tools of no server. */
  private async rootItems(client: GatewayClient): Promise<MCPTreeItem[]> {
    try {
      const [servers, tools] = await Promise.all([
        client.listMCPServers(),
        client.listMCPTools(),
      ]);
      this.servers = servers;
      const grouped = groupTools(tools);
      this.standaloneTools = grouped.standalone;
      this.onLoad?.({ ok: true });
      return [
        new McpAppsStatusItem(this.mcpAppsState, this.mcpAppsUrl),
        ...servers.map((srv) => serverRowItem(srv, grouped.byServer)),
        ...grouped.standalone.map((t) => new MCPToolItem(t)),
      ];
    } catch (err: unknown) {
      this.onLoad?.(loadFailed(err));
      return [serverItem(await namedErrorRow("mcp", "MCP servers and tools", err, this.where), [])];
    }
  }

  setMcpAppsState(state: McpAppsState, url?: string): void {
    this.mcpAppsState = state;
    this.mcpAppsUrl = url;
    this.refresh();
  }

  refresh(): void {
    this._onDidChange.fire(undefined);
  }

  dispose(): void {
    this._onDidChange.dispose();
  }
}

/** Tools by the server they belong to; those of no server apart. */
function groupTools(tools: MCPTool[]): { byServer: Map<string, MCPTool[]>; standalone: MCPTool[] } {
  const byServer = new Map<string, MCPTool[]>();
  const standalone: MCPTool[] = [];
  for (const t of tools) {
    const list = t.server ? byServer.get(t.server) ?? [] : standalone;
    list.push(t);
    if (t.server) byServer.set(t.server, list);
  }
  return { byServer, standalone };
}

/** One server: the status is the row's icon and a word (`$(icon)` is not drawn in a description). */
function serverRowItem(srv: MCPServer, byServer: Map<string, MCPTool[]>): MCPServerItem {
  const tools = byServer.get(srv.name ?? srv.server_id ?? "") ?? srv.tools ?? [];
  return serverItem(mcpServerRow(srv, tools.length), tools);
}

/** A server row, or the row said in its place when the list could not be loaded. */
function serverItem(spec: RowSpec, tools: MCPTool[]): MCPServerItem {
  return applyRow(new MCPServerItem(spec.label, spec.description, spec.contextValue, tools), spec);
}

export class MCPServerItem extends vscode.TreeItem {
  constructor(
    label: string,
    description: string,
    contextValue: string,
    public readonly tools: MCPTool[],
  ) {
    super(
      label,
      (tools?.length ?? 0) > 0
        ? vscode.TreeItemCollapsibleState.Collapsed
        : vscode.TreeItemCollapsibleState.None,
    );
    this.description = description;
    this.contextValue = contextValue;
    this.iconPath = new vscode.ThemeIcon("server-process");
  }
}

export class MCPToolItem extends vscode.TreeItem {
  public readonly toolName: string;
  public readonly toolSchema?: Record<string, unknown>;

  constructor(tool: MCPTool) {
    super(tool.name ?? "", vscode.TreeItemCollapsibleState.None);
    this.toolName = tool.name;
    this.toolSchema = tool.inputSchema;
    this.description = tool.description;
    this.contextValue = "mcp-tool";
    this.iconPath = new vscode.ThemeIcon("symbol-method");
    this.accessibilityInformation = { label: spokenRow(tool.name ?? "", "MCP tool", tool.description) };
    this.tooltip = new vscode.MarkdownString(
      `**${tool.name}**\n\n${tool.description}${tool.server ? `\n\n*Server: ${tool.server}*` : ""}`,
    );
  }
}

export class McpAppsStatusItem {
  constructor(
    public readonly state: McpAppsState,
    public readonly url?: string,
  ) {}
}
