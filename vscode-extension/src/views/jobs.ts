/**
 * Job tree view — sidebar panel for listing and managing
 * durable jobs via Gateway /gw/jobs/*.
 */

import * as vscode from "vscode";
import { GatewayClient, type Job } from "../gateway-client";
import { applyRow, loadFailed, namedErrorRow, type LoadListener, type ServerNamer } from "./row-item";
import { emptyRow, jobName, jobRows, type RowSpec } from "./tree-rows";

const STATUS_ICONS: Record<string, vscode.ThemeIcon> = {
  planned: new vscode.ThemeIcon("clock"),
  queued: new vscode.ThemeIcon("clock"),
  running: new vscode.ThemeIcon("loading~spin"),
  completed: new vscode.ThemeIcon("pass-filled", new vscode.ThemeColor("testing.iconPassed")),
  all_complete: new vscode.ThemeIcon("pass-filled", new vscode.ThemeColor("testing.iconPassed")),
  failed: new vscode.ThemeIcon("error", new vscode.ThemeColor("testing.iconFailed")),
  cancelled: new vscode.ThemeIcon("circle-slash"),
  lost: new vscode.ThemeIcon("warning", new vscode.ThemeColor("problemsWarningIcon.foreground")),
};

export class JobTreeProvider
  implements vscode.TreeDataProvider<JobItem>, vscode.Disposable
{
  private readonly _onDidChange = new vscode.EventEmitter<JobItem | undefined>();
  readonly onDidChangeTreeData = this._onDidChange.event;
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(
    private readonly getClient: () => GatewayClient | undefined,
    /** Told how each load ended, so the status bar item follows the list. */
    private readonly onLoad?: LoadListener,
    /** Names the server in use for the row of a list that could not be loaded. */
    private readonly where?: ServerNamer,
  ) {}

  // ── TreeDataProvider ───────────────────────────────────────

  getTreeItem(element: JobItem): vscode.TreeItem {
    return element;
  }

  async getChildren(): Promise<JobItem[]> {
    const client = this.getClient();
    if (!client) {
      // Signed out: no row; the view's welcome ("Sign in to R4", package.json
      // viewsWelcome) is shown instead, with the button that signs in.
      return [];
    }

    // Public sources are plain OpenAI-compatible endpoints with no durable job
    // control plane. Show an intentional placeholder rather than a 404 error.
    if (client.isPublic()) {
      return [
        new JobItem(
          "Not available for public sources",
          "Jobs require a platform (UMRS gateway) source",
          "job-unavailable",
          vscode.TreeItemCollapsibleState.None,
        ),
      ];
    }

    let jobs: Job[];
    try {
      jobs = await client.listJobs();
    } catch (err: unknown) {
      this.onLoad?.(loadFailed(err));
      return [placeholderItem(await namedErrorRow("job", "jobs", err, this.where))];
    }
    this.onLoad?.({ ok: true });

    if (jobs.length === 0) {
      return [placeholderItem(emptyRow("job", "No jobs yet", "Jobs you start are listed here"))];
    }
    const shown = jobs.slice(0, 50);
    return jobRows(shown, Date.now()).map((spec, index) => jobItem(shown[index], spec));
  }

  // ── Refresh / polling ──────────────────────────────────────

  refresh(): void {
    this._onDidChange.fire(undefined);
  }

  startPolling(intervalMs: number): void {
    this.stopPolling();
    if (intervalMs > 0) {
      this.timer = setInterval(() => this.refresh(), intervalMs);
    }
  }

  stopPolling(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  dispose(): void {
    this.stopPolling();
    this._onDidChange.dispose();
  }
}

/** A row that is not a job (could not load, nothing to list): no job action applies. */
function placeholderItem(spec: RowSpec): JobItem {
  return applyRow(new JobItem(spec.label, spec.description, spec.contextValue, vscode.TreeItemCollapsibleState.None), spec);
}

/** One job: named by its type, the status as icon and word; a click opens its details. */
function jobItem(job: Job, spec: RowSpec): JobItem {
  const item = applyRow(new JobItem(spec.label, spec.description, spec.contextValue, vscode.TreeItemCollapsibleState.None), spec);
  item.iconPath = STATUS_ICONS[(job.status ?? "").toLowerCase()] ?? new vscode.ThemeIcon("circle-outline");
  item.jobId = job.id;
  item.jobName = jobName(job);
  item.command = { command: "r4.jobLogs", title: "View Job Details", arguments: [item] };
  return item;
}

export class JobItem extends vscode.TreeItem {
  jobId?: string;
  /** The job's name (its type), for messages that name it in full. */
  jobName?: string;

  constructor(
    label: string,
    description: string,
    contextValue: string,
    collapsibleState: vscode.TreeItemCollapsibleState,
  ) {
    super(label, collapsibleState);
    this.description = description;
    this.contextValue = contextValue;
  }
}
