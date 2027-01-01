/**
 * Workflow tree view — sidebar panel for browsing and triggering
 * workflows via Gateway /gw/workflows/*.
 *
 * ADR-113 WV4 (2026-11-09): a workflow row reads `name` with
 * `v<default> (+N)`; one with several versions expands to a child per
 * version, and triggering a child runs exactly that version.
 */

import * as vscode from "vscode";
import {
  GatewayClient,
  type Workflow,
} from "../gateway-client";
import { versionRowSpecs, workflowRowSpec } from "../workflow-versions";
import { applyRow, loadFailed, namedErrorRow, type LoadListener, type ServerNamer } from "./row-item";
import { emptyRow, spokenRow, type RowSpec } from "./tree-rows";

export class WorkflowTreeProvider
  implements vscode.TreeDataProvider<WorkflowItem>, vscode.Disposable
{
  private readonly _onDidChange = new vscode.EventEmitter<WorkflowItem | undefined>();
  readonly onDidChangeTreeData = this._onDidChange.event;

  constructor(
    private readonly getClient: () => GatewayClient | undefined,
    /** Told how each load ended, so the status bar item follows the list. */
    private readonly onLoad?: LoadListener,
    /** Names the server in use for the row of a list that could not be loaded. */
    private readonly where?: ServerNamer,
  ) {}

  getTreeItem(element: WorkflowItem): vscode.TreeItem {
    return element;
  }

  async getChildren(element?: WorkflowItem): Promise<WorkflowItem[]> {
    if (element) return element.workflow ? versionItems(element.workflow) : [];
    const client = this.getClient();
    if (!client) {
      // Signed out: no row; the view's welcome ("Sign in to R4", package.json
      // viewsWelcome) is shown instead, with the button that signs in.
      return [];
    }

    // Public sources have no workflow control plane. Show an intentional
    // placeholder rather than a 404 from the missing /gw/workflows routes.
    if (client.isPublic()) {
      return [
        new WorkflowItem(
          "Not available for public sources",
          "Workflows require a platform (UMRS gateway) source",
          "workflow-unavailable",
        ),
      ];
    }

    let workflows: Workflow[];
    try {
      workflows = await client.listWorkflows();
    } catch (err: unknown) {
      this.onLoad?.(loadFailed(err));
      return [placeholderItem(await namedErrorRow("workflow", "workflows", err, this.where))];
    }
    this.onLoad?.({ ok: true });

    if (workflows.length === 0) {
      return [placeholderItem(emptyRow("workflow", "No workflows registered", "This server lists no workflow yet"))];
    }

    return workflows.map(workflowItem);
  }

  refresh(): void {
    this._onDidChange.fire(undefined);
  }

  dispose(): void {
    this._onDidChange.dispose();
  }
}

/** One workflow row: `name` + `v<default> (+N) · description`. */
function workflowItem(w: Workflow): WorkflowItem {
  const spec = workflowRowSpec(w);
  const item = new WorkflowItem(spec.label, spec.description, "workflow");
  item.workflowId = w.workflow_id;
  item.workflowName = w.name;
  item.workflow = w;
  item.iconPath = new vscode.ThemeIcon("symbol-event");
  if (spec.expandable) item.collapsibleState = vscode.TreeItemCollapsibleState.Collapsed;
  const tags = w.tags && w.tags.length > 0 ? `Tags: ${w.tags.join(", ")}` : "";
  item.tooltip = [w.name, spec.description, tags, "The play button runs it."].filter(Boolean).join("\n");
  // Announced by its name, not by its tags.
  item.accessibilityInformation = { label: spokenRow(w.name, "workflow", spec.description, tags) };
  return item;
}

/** A child per registered version; its trigger runs that version. */
function versionItems(w: Workflow): WorkflowItem[] {
  return versionRowSpecs(w).map((spec) => {
    const item = new WorkflowItem(spec.label, spec.description, "workflow-version");
    item.workflowId = w.workflow_id;
    item.workflowName = w.name;
    item.workflowVersion = spec.version;
    item.iconPath = new vscode.ThemeIcon("tag");
    const ref = `${w.name}@${spec.version}`;
    item.tooltip = `Run ${ref}${spec.description ? ` (${spec.description})` : ""}`;
    item.accessibilityInformation = { label: spokenRow(ref, "workflow version", spec.description, "press Enter to run it") };
    // A click on a version asks for its parameters and, once confirmed, runs it.
    item.command = { command: "r4.triggerWorkflow", title: "Run Workflow", arguments: [item] };
    return item;
  });
}

/** A row that is not a workflow (could not load, nothing to list). */
function placeholderItem(spec: RowSpec): WorkflowItem {
  return applyRow(new WorkflowItem(spec.label, spec.description, spec.contextValue), spec);
}

export class WorkflowItem extends vscode.TreeItem {
  workflowId?: string;
  workflowName?: string;
  /** The catalog row (top-level rows only): its versions feed the picker. */
  workflow?: Workflow;
  /** Set on a version child: the exact version to run. */
  workflowVersion?: string;

  constructor(
    label: string,
    description: string,
    contextValue: string,
  ) {
    super(label, vscode.TreeItemCollapsibleState.None);
    this.description = description;
    this.contextValue = contextValue;
  }
}
