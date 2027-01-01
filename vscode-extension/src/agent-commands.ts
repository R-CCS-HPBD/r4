/**
 * Palette commands for the R4 Agent view's stuck states (review 2026-12-30,
 * vscode-acp-rubric-20 and -18): restart the agent, open R4's settings,
 * choose the program that runs the chat, show the view's Help, and the one
 * list "R4: Choose Default Model" offers. No vscode import: the editor is
 * passed in, so the unit tests run without it.
 */

import { AGENT_VIEW_FOCUS_COMMAND } from "./focus-agent";
import { BACKEND_CHOICES } from "./view-requests";

type RunCommand = (command: string, ...args: unknown[]) => PromiseLike<unknown>;

interface CommandRegistry {
  registerCommand(command: string, handler: (...args: never[]) => unknown): { dispose(): unknown };
  executeCommand: RunCommand;
}

export interface BackendItem {
  label: string;
  description: string;
  detail: string;
  id: string;
}

export interface AgentCommandDeps {
  commands: CommandRegistry;
  view: { restartFromCommand(): Promise<boolean>; showHelp(): void };
  /** The setting `r4.agent.backend`. */
  backend: { get(): string; set(value: string): PromiseLike<unknown> };
  pick(items: BackendItem[], title: string): PromiseLike<BackendItem | undefined>;
}

/** This extension's settings, filtered in the Settings editor. */
export const SETTINGS_QUERY = "@ext:mnagaso.r4-platform";

/** The quick pick rows, the one in use marked in words. */
export function backendItems(current: string): BackendItem[] {
  return BACKEND_CHOICES.map((choice) => ({
    id: choice.id,
    label: choice.label,
    description: choice.id === current ? "in use" : "",
    detail: choice.detail,
  }));
}

/** Restart where the user can see it: the view's own Restart when it is
 * open; a view that was never opened starts its agent when it is shown. */
async function restartAgent(deps: AgentCommandDeps): Promise<void> {
  await deps.view.restartFromCommand();
  await deps.commands.executeCommand(AGENT_VIEW_FOCUS_COMMAND);
}

async function chooseBackend(deps: AgentCommandDeps): Promise<void> {
  const current = deps.backend.get();
  const picked = await deps.pick(backendItems(current), "Which program runs the chat in the R4 Agent view");
  if (!picked || picked.id === current) return;
  await deps.backend.set(picked.id);
  await restartAgent(deps);
}

async function showHelp(deps: AgentCommandDeps): Promise<void> {
  await deps.commands.executeCommand(AGENT_VIEW_FOCUS_COMMAND);
  deps.view.showHelp();
}

export function registerAgentCommands(deps: AgentCommandDeps): Array<{ dispose(): unknown }> {
  const { commands } = deps;
  return [
    commands.registerCommand("r4.agent.restart", () => restartAgent(deps)),
    commands.registerCommand("r4.agent.chooseBackend", () => chooseBackend(deps)),
    commands.registerCommand("r4.showHelp", () => showHelp(deps)),
    commands.registerCommand("r4.openSettings", () => commands.executeCommand("workbench.action.openSettings", SETTINGS_QUERY)),
  ];
}

// ── "R4: Choose Default Model" ──────────────────────────────────────────────

export interface ModelPickItem {
  label: string;
  description?: string;
  /** The model name the setting stores; absent on a separator. */
  model?: string;
  /** VS Code's QuickPickItemKind.Separator (-1). */
  kind?: number;
}

const SEPARATOR = -1;

/** `model@source` (the Agent view's id) names the model `model`. */
function modelName(id: string): string {
  const at = id.lastIndexOf("@");
  return at > 0 ? id.slice(0, at) : id;
}

function marked(model: string, current: string, description: string): string {
  return model === current ? `current default${description ? ` · ${description}` : ""}` : description;
}

function readyItems(ready: ReadonlyArray<{ id: string; label: string }>, current: string): ModelPickItem[] {
  const seen = new Set<string>();
  const items: ModelPickItem[] = [];
  for (const option of ready) {
    const model = modelName(option.id);
    if (seen.has(model)) continue;
    seen.add(model);
    items.push({ label: option.label, description: marked(model, current, "ready"), model });
  }
  return items;
}

/**
 * The rows of "R4: Choose Default Model": first the models that are ready,
 * exactly as the Agent view's "Chat model" list names them, then under "Not
 * running" the registered models with no ready endpoint.
 */
export function defaultModelItems(
  ready: ReadonlyArray<{ id: string; label: string }>,
  registered: ReadonlyArray<{ name: string; scope?: string }>,
  current: string,
): ModelPickItem[] {
  const items = readyItems(ready, current);
  const running = new Set(items.map((item) => item.model));
  const idle = registered.filter((model) => !running.has(model.name));
  if (idle.length === 0) return items;
  return [
    ...items,
    { label: "Not running", kind: SEPARATOR },
    ...idle.map((model) => ({ label: model.name, description: marked(model.name, current, model.scope ?? ""), model: model.name })),
  ];
}
