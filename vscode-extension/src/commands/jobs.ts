/**
 * The job commands (View Job Details, Cancel Job, Retry Job), from a Jobs
 * row or from the palette (review 2026-12-30).
 *
 * - Run without a row, a command asks which job; it never does nothing.
 * - Cancel and Retry ask once, naming the job in full.
 * - Details open as a read-only document (`r4-job:` scheme): no "Untitled",
 *   nothing to save, closed by Close All, never attached to a chat message.
 */

import * as vscode from "vscode";
import type { GatewayClient, Job } from "../gateway-client";
import { showGatewayError } from "../gateway-error";
import { jobName, jobRows } from "../views/tree-rows";

export const JOB_SCHEME = "r4-job";

/** What a job command needs of a row: the Jobs tree's item, or a picked job. */
export interface JobRef {
  jobId?: string;
  jobName?: string;
  /** The row's label: the name, with the mark that tells jobs of one name apart. */
  label?: unknown;
}

export interface JobCommandDeps {
  getClient: () => GatewayClient | undefined;
  /** Reloads the Jobs view after a job changed. */
  refreshJobs: () => void;
}

type JobAction = "details" | "cancel" | "retry";

const ACTION_STATUSES: Record<JobAction, Set<string> | undefined> = {
  details: undefined,
  cancel: new Set(["planned", "queued", "running"]),
  retry: new Set(["failed"]),
};

const NOTHING_TO_PICK: Record<JobAction, string> = {
  details: "R4: There are no jobs to show.",
  cancel: "R4: No job is planned, queued or running, so there is nothing to cancel.",
  retry: "R4: No job has failed, so there is nothing to retry.",
};

const PICK_TITLES: Record<JobAction, string> = {
  details: "R4: which job's details?",
  cancel: "R4: which job to cancel?",
  retry: "R4: which failed job to retry?",
};

/** `name (id)`: the job named in full, for questions and messages. */
export function fullJobName(job: JobRef): string {
  const id = job.jobId ?? "";
  return job.jobName && job.jobName !== id ? `${job.jobName} (${id})` : id;
}

/** The jobs an action applies to, as quick-pick rows (name, status and age, full id). */
export function jobPickItems(jobs: Job[], action: JobAction, now: number): (vscode.QuickPickItem & JobRef)[] {
  const allowed = ACTION_STATUSES[action];
  const usable = jobs.filter((job) => !allowed || allowed.has((job.status ?? "").toLowerCase()));
  return jobRows(usable, now).map((row, index) => ({
    label: row.label,
    description: row.description,
    detail: usable[index].id,
    jobId: usable[index].id,
    jobName: jobName(usable[index]),
  }));
}

async function signedInClient(deps: JobCommandDeps): Promise<GatewayClient | undefined> {
  const client = deps.getClient();
  if (client) return client;
  const signIn = "Sign in";
  const picked = await vscode.window.showWarningMessage("R4: Sign in first to see your jobs.", signIn);
  if (picked === signIn) await vscode.commands.executeCommand("r4.login");
  return undefined;
}

/** The row the command was run on, else the job the user picks from the list. */
async function resolveJob(client: GatewayClient, action: JobAction, item?: JobRef): Promise<JobRef | undefined> {
  if (item?.jobId) return item;
  const items = jobPickItems(await client.listJobs(), action, Date.now());
  if (items.length === 0) {
    void vscode.window.showInformationMessage(NOTHING_TO_PICK[action]);
    return undefined;
  }
  return vscode.window.showQuickPick(items, { title: PICK_TITLES[action], matchOnDetail: true, matchOnDescription: true });
}

/** One question naming the job and what will happen; true when the user goes on. */
async function confirmed(question: string, consequence: string, go: string, keep: string): Promise<boolean> {
  const picked = await vscode.window.showWarningMessage(
    question,
    { modal: true, detail: consequence },
    { title: go },
    { title: keep, isCloseAffordance: true },
  );
  return picked?.title === go;
}

// ── Details: a read-only document ──────────────────────────────

/** The tab's name: the job as its row names it, so two jobs of one name open under two titles. */
function tabName(job: JobRef): string {
  const shown = typeof job.label === "string" && job.label ? job.label : job.jobName;
  return (shown || "job").replace(/[^\w.-]+/g, "-");
}

function detailsUri(job: JobRef): vscode.Uri {
  const name = tabName(job);
  return vscode.Uri.from({ scheme: JOB_SCHEME, path: `/${encodeURIComponent(job.jobId ?? "")}/${name}.log` });
}

/** Serves the report of each job that was opened; a reopened job shows its newest report. */
export class JobDetailsProvider implements vscode.TextDocumentContentProvider, vscode.DocumentLinkProvider {
  private readonly reports = new Map<string, string>();
  private readonly changed = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.changed.event;

  set(uri: vscode.Uri, report: string): void {
    this.reports.set(uri.toString(), report);
    this.changed.fire(uri);
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.reports.get(uri.toString()) ?? "These job details are no longer available: open the job again from the Jobs view.";
  }

  /** A log that is a web address is a link; any other location stays text. */
  provideDocumentLinks(document: vscode.TextDocument): vscode.DocumentLink[] {
    return logLinks(document.getText()).map(
      (link) => new vscode.DocumentLink(
        new vscode.Range(link.line, link.start, link.line, link.end),
        vscode.Uri.parse(link.url),
      ),
    );
  }

  dispose(): void {
    this.changed.dispose();
  }
}

export interface LogLink {
  line: number;
  start: number;
  end: number;
  url: string;
}

/** The `log: http(s)://…` lines of a job report, with where the address sits. */
export function logLinks(report: string): LogLink[] {
  const links: LogLink[] = [];
  report.split("\n").forEach((text, line) => {
    const match = /^\s*log: (https?:\/\/\S+)/.exec(text);
    if (!match) return;
    const start = text.indexOf(match[1]);
    links.push({ line, start, end: start + match[1].length, url: match[1] });
  });
  return links;
}

async function openDetails(provider: JobDetailsProvider, client: GatewayClient, job: JobRef): Promise<void> {
  const report = await client.getJobReport(job.jobId ?? "");
  const uri = detailsUri(job);
  provider.set(uri, report);
  const doc = await vscode.workspace.openTextDocument(uri);
  await vscode.window.showTextDocument(doc, { preview: true });
}

// ── The three commands ─────────────────────────────────────────

async function viewDetails(deps: JobCommandDeps, provider: JobDetailsProvider, item?: JobRef): Promise<void> {
  const client = await signedInClient(deps);
  if (!client) return;
  try {
    const job = await resolveJob(client, "details", item);
    if (job) await openDetails(provider, client, job);
  } catch (err) {
    showGatewayError(err, "load the job's details");
  }
}

async function cancelJob(deps: JobCommandDeps, item?: JobRef): Promise<void> {
  const client = await signedInClient(deps);
  if (!client) return;
  try {
    const job = await resolveJob(client, "cancel", item);
    if (!job?.jobId) return;
    const name = fullJobName(job);
    const go = await confirmed(
      `Cancel job ${name}?`,
      "It stops running and gives up its place in the queue. A cancelled job cannot be continued.",
      "Cancel job",
      "Keep job",
    );
    if (!go) return;
    await client.cancelJob(job.jobId);
    void vscode.window.showInformationMessage(`R4: Cancel requested for job ${name}.`);
    deps.refreshJobs();
  } catch (err) {
    showGatewayError(err, "cancel the job");
  }
}

async function retryJob(deps: JobCommandDeps, item?: JobRef): Promise<void> {
  const client = await signedInClient(deps);
  if (!client) return;
  try {
    const job = await resolveJob(client, "retry", item);
    if (!job?.jobId) return;
    const name = fullJobName(job);
    const go = await confirmed(
      `Retry job ${name}?`,
      "It is queued again with the same settings and uses compute time again.",
      "Retry job",
      "Don't retry",
    );
    if (!go) return;
    await client.retryJob(job.jobId);
    void vscode.window.showInformationMessage(`R4: Retry requested for job ${name}.`);
    deps.refreshJobs();
  } catch (err) {
    showGatewayError(err, "retry the job");
  }
}

export function registerJobCommands(deps: JobCommandDeps): vscode.Disposable[] {
  const provider = new JobDetailsProvider();
  return [
    provider,
    vscode.workspace.registerTextDocumentContentProvider(JOB_SCHEME, provider),
    vscode.languages.registerDocumentLinkProvider({ scheme: JOB_SCHEME }, provider),
    vscode.commands.registerCommand("r4.jobLogs", (item?: JobRef) => viewDetails(deps, provider, item)),
    vscode.commands.registerCommand("r4.jobCancel", (item?: JobRef) => cancelJob(deps, item)),
    vscode.commands.registerCommand("r4.jobRetry", (item?: JobRef) => retryJob(deps, item)),
  ];
}
