/**
 * Requests of the Agent view (and of a chat tab) that are not about the chat
 * itself (review 2026-12-30, D4 and D6):
 *
 * - which pane a request belongs to, so a failure of that pane is said in
 *   the pane and never as the chat's connection status;
 * - the few things the webview may ask the editor to do for it (open one of
 *   this extension's settings).
 *
 * Pure apart from the `run` callback, so the unit tests need no editor.
 */

export type ViewPane = "studio" | "system" | "knowledge";

const PANE_OF: Readonly<Record<string, ViewPane>> = {
  refreshSystem: "system",
  setSkillActive: "system",
  checkMcpHealth: "system",
  refreshKnowledge: "knowledge",
  ingestKnowledge: "knowledge",
  pickKnowledgeFiles: "knowledge",
  catalogSearch: "knowledge",
  setKnowledgeGraphConstraints: "knowledge",
  refreshStudio: "studio",
  runWorkflow: "studio",
  describeWorkflow: "studio",
  startResearchLoop: "studio",
  stopResearchLoop: "studio",
  cancelExecution: "studio",
  approveGateStep: "studio",
  removeWatch: "studio",
};

/** The pane a view request belongs to; undefined for the chat's own requests.
 * Creating or switching a project is asked from the Chat top bar as well as
 * from Studio, so it is not a pane's request: its failure is said where it
 * was asked (see `projectFailure`). */
export function paneOfMessage(type: unknown): ViewPane | undefined {
  return typeof type === "string" ? PANE_OF[type] : undefined;
}

const PANE_NAME: Readonly<Record<ViewPane, string>> = {
  studio: "Studio",
  system: "System",
  knowledge: "Knowledge",
};

function sentence(detail: string): string {
  const text = detail.trim().replace(/\s+/g, " ");
  if (!text) return "";
  return /[.!?…]$/.test(text) ? text : `${text}.`;
}

/** A request that only reads the pane again (its Retry repeats it). */
function isLoad(type: unknown): boolean {
  return typeof type === "string" && type.startsWith("refresh");
}

export interface PaneFailure {
  message: string;
  /** The request was an action, not a load: the pane's button reloads the
   * pane, it does not repeat the action, and says so. */
  action: boolean;
}

/**
 * What a pane says when its request failed: one sentence, the cause, and the
 * step that exists there (the pane's own button). `helperDown` is true when
 * the `r4 acp` program the pane reads did not start or went away.
 */
export function paneFailure(pane: ViewPane, type: unknown, detail: string, helperDown: boolean): PaneFailure {
  const name = PANE_NAME[pane];
  const cause = sentence(detail);
  if (helperDown) {
    return {
      message: `${name} could not load: the r4 program it reads (r4 acp) did not start.${cause ? ` ${cause}` : ""} Check the setting r4.cliPath, then Retry.`,
      action: false,
    };
  }
  if (isLoad(type)) return { message: `${name} could not load: ${cause || "no reason was given."}`, action: false };
  return { message: `${name} could not do that: ${cause || "no reason was given."}`, action: true };
}

/** The typed code of a start refused in a project that starts a workflow
 * only from a plan (ADR-139): `error.data.code` of the `r4 acp` answer. */
const PLAN_REQUIRED = "workflows.plan_required";

/**
 * What the pane says when a workflow start was refused for want of a plan;
 * undefined for any other failure. The answer's message already says that
 * nothing was started and names the plan and commit commands, so it is shown
 * whole and as it came: a prefix would bury the next step, a cut would lose
 * the commands.
 */
export function planRequiredFailure(error: unknown): PaneFailure | undefined {
  const data = (error as { data?: unknown } | null)?.data;
  const code = typeof data === "object" && data !== null ? (data as { code?: unknown }).code : undefined;
  if (code !== PLAN_REQUIRED || !(error instanceof Error)) return undefined;
  return { message: sentence(error.message), action: true };
}

/**
 * The sentence a cancel answered (`message` of `workflows/cancel` and
 * `jobs/cancel`, ADR-139 D-5): how far the cancel got, since an answered
 * cancel means requested, not ended. Undefined from an `r4` that sends none.
 */
export function cancelAnswerText(result: unknown): string | undefined {
  const message = (result as { message?: unknown } | null)?.message;
  return typeof message === "string" && message.trim() ? sentence(message) : undefined;
}

/** The text alone (a request known to be an action or a failed helper). */
export function paneErrorText(pane: ViewPane, detail: string, helperDown: boolean): string {
  return paneFailure(pane, undefined, detail, helperDown).message;
}

export interface ProjectFailure {
  action: "create" | "switch";
  projectId: string;
  message: string;
}

const PROJECT_ACTIONS: Readonly<Record<string, ProjectFailure["action"]>> = {
  createProject: "create",
  switchProject: "switch",
};

/**
 * A project that could not be created or switched to (review 2026-12-30, D3
 * and D6): what failed with the project's id, the cause, and the next step.
 * The view puts the id back where it was typed. Undefined for any other
 * request.
 */
export function projectFailure(message: { type?: unknown; projectId?: unknown }, detail: string, helperDown: boolean): ProjectFailure | undefined {
  const action = typeof message.type === "string" ? PROJECT_ACTIONS[message.type] : undefined;
  if (!action) return undefined;
  const projectId = typeof message.projectId === "string" ? message.projectId : "";
  const what = action === "create" ? `Project "${projectId}" was not created` : `The project was not changed to "${projectId}"`;
  const cause = sentence(detail);
  const text = helperDown
    ? `${what}: the r4 program that keeps projects (r4 acp) did not start.${cause ? ` ${cause}` : ""} Check the setting r4.cliPath, then try again.`
    : `${what}: ${cause || "no reason was given."} Try again, or choose another id.`;
  return { action, projectId, message: text };
}

/**
 * A project asked for in a chat tab that the tab cannot make (it has no
 * `r4 acp` program): the same message as any failed create, with the place
 * where projects are made, so the picker reopens with the id and the reason
 * beside it instead of closing with no word (review 2026-12-30, D3).
 */
export function projectNotInTab(message: { type?: unknown; projectId?: unknown }): ProjectFailure | undefined {
  const failure = projectFailure(message, "", false);
  if (!failure) return undefined;
  const what = failure.message.slice(0, failure.message.indexOf(":"));
  const where = failure.action === "create" ? "projects are created" : "the project is changed";
  return { ...failure, message: `${what}: ${where} in the side bar's R4 Agent view. This tab carries one chat.` };
}

/** What a chat tab says for a pane it does not have. */
export function paneNotInTabText(pane: ViewPane): string {
  return `${PANE_NAME[pane]} is in the side bar's R4 Agent view. This tab carries one chat.`;
}

/** Settings the view may open: this extension's own, by exact key. */
export const OPENABLE_SETTINGS: ReadonlySet<string> = new Set([
  "r4.agent.backend",
  "r4.cliPath",
  "r4.pythonPath",
  "r4.defaultModel",
]);

type RunCommand = (command: string, ...args: unknown[]) => PromiseLike<unknown>;

type HostAction = (message: Record<string, unknown>, run: RunCommand) => PromiseLike<unknown> | undefined;

const HOST_ACTIONS: Readonly<Record<string, HostAction>> = {
  openSetting: (message, run) => {
    const key = typeof message.key === "string" ? message.key : "";
    return OPENABLE_SETTINGS.has(key) ? run("workbench.action.openSettings", key) : undefined;
  },
};

/**
 * Run the editor action a view message asks for. True when the message was
 * one of these (answered or refused), so the caller does not route it on.
 */
export async function runViewHostAction(message: Record<string, unknown>, run: RunCommand): Promise<boolean> {
  const action = typeof message.type === "string" ? HOST_ACTIONS[message.type] : undefined;
  if (!action) return false;
  await action(message, run);
  return true;
}

/** The two programs that can run the chat of the Agent view, in the words
 * the setting, the quick pick and Help all use. */
export const BACKEND_CHOICES: ReadonlyArray<{ id: "bridge" | "acp"; label: string; detail: string }> = [
  {
    id: "bridge",
    label: "bridge",
    detail: "The same engine as the R4 console: slash commands, approval cards and plan cards work in the view. The default.",
  },
  {
    id: "acp",
    label: "acp",
    detail: "The older r4 acp program: fewer slash commands, approvals asked in VS Code dialogs.",
  },
];
