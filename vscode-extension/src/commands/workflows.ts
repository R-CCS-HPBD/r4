/**
 * "R4: Run Workflow" and "R4: Cancel Workflow Execution", from the Workflows
 * view or the palette (review 2026-12-30).
 *
 * - Without a row the command offers the workflows the server lists (the
 *   last entry types a name), instead of an empty text box.
 * - One verb, "run", names the action everywhere.
 * - Starting a run asks once, naming the workflow, its version and the
 *   parameters it will get.
 */

import * as vscode from "vscode";
import type { GatewayClient, Workflow } from "../gateway-client";
import { showGatewayError } from "../gateway-error";
import {
  needsVersionPick,
  parseWorkflowRef,
  runLabel,
  versionPickItems,
  workflowRefLabel,
  workflowRowSpec,
} from "../workflow-versions";

/** What the command needs of a Workflows row (a workflow, or one of its versions). */
export interface WorkflowRef {
  workflowName?: string;
  workflow?: Workflow;
  workflowVersion?: string;
}

export interface WorkflowCommandDeps {
  getClient: () => GatewayClient | undefined;
  /** Reloads the Workflows view after a run started or stopped. */
  refreshWorkflows: () => void;
}

type WorkflowPick = vscode.QuickPickItem & { workflow?: Workflow; typed?: boolean };

const TYPE_A_NAME = "$(edit) Type a name…";

/** The server's workflows as quick-pick rows, then the entry that types a name. */
export function workflowPickItems(workflows: Workflow[]): WorkflowPick[] {
  const rows = workflows.map((workflow): WorkflowPick => ({
    label: workflow.name,
    description: workflowRowSpec(workflow).description,
    detail: workflow.tags?.length ? `Tags: ${workflow.tags.join(", ")}` : undefined,
    workflow,
  }));
  return [...rows, { label: TYPE_A_NAME, description: "name, or name@version for one version", typed: true }];
}

async function signedInClient(deps: WorkflowCommandDeps): Promise<GatewayClient | undefined> {
  const client = deps.getClient();
  if (client) return client;
  const signIn = "Sign in";
  const picked = await vscode.window.showWarningMessage("R4: Sign in first to run a workflow.", signIn);
  if (picked === signIn) await vscode.commands.executeCommand("r4.login");
  return undefined;
}

/** A typed `name` or `name@version`; Enter on an empty box says a name is needed. */
async function typeWorkflowName(): Promise<WorkflowRef | undefined> {
  const typed = await vscode.window.showInputBox({
    title: "Run Workflow",
    prompt: "Workflow name (name@version runs that version)",
    validateInput: (value) => (value.trim() ? undefined : "Type a workflow name, or press Escape: nothing is started."),
  });
  if (!typed?.trim()) return undefined;
  const ref = parseWorkflowRef(typed.trim());
  return { workflowName: ref.name, workflowVersion: ref.version };
}

/** The workflow to run when the command came without a row: picked from the server's list. */
async function pickWorkflow(client: GatewayClient): Promise<WorkflowRef | undefined> {
  const workflows = await client.listWorkflows();
  if (workflows.length === 0) {
    void vscode.window.showInformationMessage("R4: This server lists no workflow. Type the name of one to run it.");
    return typeWorkflowName();
  }
  const picked = await vscode.window.showQuickPick(workflowPickItems(workflows), {
    title: "Run Workflow",
    placeHolder: "Which workflow?",
    matchOnDescription: true,
    matchOnDetail: true,
  });
  if (!picked) return undefined;
  if (picked.typed) return typeWorkflowName();
  return { workflowName: picked.workflow?.name, workflow: picked.workflow };
}

/**
 * The version a run uses (ADR-113 WV4): a version row's own version, a typed
 * `name@X`, else a quick pick (default first) when the workflow lists
 * several; a workflow with one version (or an older server) asks nothing and
 * runs the server's default. Esc on the pick cancels.
 */
async function chooseVersion(target: WorkflowRef): Promise<{ version?: string; cancelled?: boolean }> {
  if (target.workflowVersion) return { version: target.workflowVersion };
  const workflow = target.workflow;
  if (!workflow || !needsVersionPick(workflow)) return {};
  const picked = await vscode.window.showQuickPick(versionPickItems(workflow), {
    title: `Version of ${workflow.name} to run`,
    placeHolder: "The default is the highest release",
  });
  return picked ? { version: picked.version } : { cancelled: true };
}

/** Why the typed parameters cannot be used, or undefined when they can. */
export function parametersProblem(text: string): string | undefined {
  if (!text.trim()) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value)
      ? undefined
      : 'Parameters are a JSON object, like {"key": "value"}.';
  } catch (err) {
    return `Not valid JSON: ${err instanceof Error ? err.message : String(err)}`;
  }
}

/** The run's parameters; undefined when the box was closed (nothing is started). */
async function askParameters(label: string): Promise<Record<string, unknown> | undefined> {
  const text = await vscode.window.showInputBox({
    title: `Parameters for ${label}`,
    prompt: "JSON parameters (leave empty for none). Nothing starts before you confirm.",
    placeHolder: '{"key": "value"}',
    // A mistake is said while the text is still in the box, not after it is gone.
    validateInput: parametersProblem,
  });
  if (text === undefined) return undefined;
  return text.trim() ? JSON.parse(text) as Record<string, unknown> : {};
}

/** The question asked once before a run starts: what runs, with which parameters. */
export function runQuestion(label: string, parameters: Record<string, unknown>): { message: string; detail: string } {
  const given = Object.keys(parameters).length > 0;
  return {
    message: `Run workflow ${label}?`,
    detail: [
      given ? `Parameters:\n${JSON.stringify(parameters, null, 2)}` : "Parameters: none.",
      "This starts a run on the R4 server and uses compute time.",
    ].join("\n\n"),
  };
}

async function confirmRun(label: string, parameters: Record<string, unknown>): Promise<boolean> {
  const go = "Run workflow";
  const question = runQuestion(label, parameters);
  const picked = await vscode.window.showWarningMessage(
    question.message,
    { modal: true, detail: question.detail },
    { title: go },
    { title: "Don't run", isCloseAffordance: true },
  );
  return picked?.title === go;
}

async function startRun(client: GatewayClient, name: string, version: string | undefined, parameters: Record<string, unknown>): Promise<void> {
  const label = workflowRefLabel(name, version);
  const execution = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `R4: Starting workflow ${label}…`, cancellable: false },
    () => client.triggerWorkflow(name, parameters, version),
  );
  // ADR-113 D-4: name the version (and digest) the run pinned.
  const ran = runLabel({ workflow_name: name, workflow_version: version, ...execution });
  void vscode.window.showInformationMessage(`R4: Workflow ${ran} is running (run ${execution.execution_id}).`);
}

export async function runWorkflow(deps: WorkflowCommandDeps, item?: WorkflowRef): Promise<void> {
  const client = await signedInClient(deps);
  if (!client) return;
  try {
    const target = item?.workflowName ? item : await pickWorkflow(client);
    if (!target?.workflowName) return;
    const choice = await chooseVersion(target);
    if (choice.cancelled) return;
    const label = workflowRefLabel(target.workflowName, choice.version);
    const parameters = await askParameters(label);
    if (!parameters || !(await confirmRun(label, parameters))) return;
    await startRun(client, target.workflowName, choice.version, parameters);
    deps.refreshWorkflows();
  } catch (err) {
    showGatewayError(err, "run the workflow");
  }
}

async function cancelExecution(deps: WorkflowCommandDeps): Promise<void> {
  const client = await signedInClient(deps);
  if (!client) return;
  const typed = await vscode.window.showInputBox({
    title: "Cancel Workflow Execution",
    prompt: "The run's id (shown when the workflow was started)",
    validateInput: (value) => (value.trim() ? undefined : "Type the run's id, or press Escape: nothing is cancelled."),
  });
  const id = typed?.trim();
  if (!id) return;
  try {
    const run = await client.getWorkflowExecution(id);
    const go = "Cancel run";
    const picked = await vscode.window.showWarningMessage(
      `Cancel run ${id} of workflow ${runLabel(run) || run.workflow_id}?`,
      { modal: true, detail: `It is ${run.status} now. It stops and cannot be continued.` },
      { title: go },
      { title: "Keep running", isCloseAffordance: true },
    );
    if (picked?.title !== go) return;
    await client.cancelWorkflowExecution(id);
    void vscode.window.showInformationMessage(`R4: Cancel requested for run ${id}.`);
    deps.refreshWorkflows();
  } catch (err) {
    showGatewayError(err, "cancel the run");
  }
}

export function registerWorkflowCommands(deps: WorkflowCommandDeps): vscode.Disposable[] {
  return [
    vscode.commands.registerCommand("r4.triggerWorkflow", (item?: WorkflowRef) => runWorkflow(deps, item)),
    vscode.commands.registerCommand("r4.cancelWorkflow", () => cancelExecution(deps)),
  ];
}
