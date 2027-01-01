/**
 * "Focus the R4 chat" (review 2026-12-30, vscode-bridge-persona-02).
 *
 * One name per thing: every R4 command and key that says it goes to the chat
 * lands in the R4 Agent view with the caret in its composer. None of them may
 * open VS Code's own Chat side bar, which puts another vendor's sign-in in
 * front of the user.
 */

/** VS Code's generated focus command of the `r4.agent` view. */
export const AGENT_VIEW_FOCUS_COMMAND = "r4.agent.focus";

/** The context key the signed-out welcome of the tree views reads. */
export const SIGNED_IN_CONTEXT = "r4.signedIn";

type RunCommand = (command: string, ...args: unknown[]) => PromiseLike<unknown>;

/** Reveal the Agent view, then put the caret in its composer. With a
 * `draft`, that line is offered as the start of the message. */
export async function focusAgentComposer(run: RunCommand, view: { focusComposer(draft?: string): void }, draft?: string): Promise<void> {
  await run(AGENT_VIEW_FOCUS_COMMAND);
  view.focusComposer(draft);
}

/** What a Research Companion row needs to start a chat. */
export interface CompanionStarter {
  readonly starter: string;
}

interface CommandRegistry {
  registerCommand(command: string, handler: (...args: never[]) => unknown): { dispose(): unknown };
  executeCommand: RunCommand;
}

/**
 * The commands that say they go to the R4 chat, on one handler each way:
 * "R4: Focus Agent", its alias `r4.focusChat` (Cmd+Escape), and a click on a
 * Research Companion row, which also offers the row's opening line. All of
 * them end in the R4 Agent view's composer.
 */
export function registerAgentFocusCommands(commands: CommandRegistry, view: { focusComposer(draft?: string): void }): Array<{ dispose(): unknown }> {
  const run: RunCommand = (command, ...args) => commands.executeCommand(command, ...args);
  const focus = (): Promise<void> => focusAgentComposer(run, view);
  const companion = async (capability?: CompanionStarter): Promise<void> => {
    if (capability) await focusAgentComposer(run, view, capability.starter);
  };
  return [
    commands.registerCommand("r4.focusAgent", focus),
    commands.registerCommand("r4.focusChat", focus),
    commands.registerCommand("r4.companionChat", companion),
  ];
}

/**
 * A focus request reaches the composer even when the webview is not there
 * yet (the R4 side bar was never opened, or the view was just re-created):
 * the request is held until the view says it is ready, then sent once. A
 * message posted to a webview that has no listener yet is dropped.
 */
export class ComposerFocus {
  private ready = false;
  private pending = false;
  private pendingDraft: string | undefined;

  constructor(private readonly post: (draft?: string) => void) {}

  /** A new webview document: nothing listens until it says "ready". */
  viewCreated(): void {
    this.ready = false;
  }

  /** The webview mounted (its "ready" message). */
  viewReady(): void {
    this.ready = true;
    if (!this.pending) return;
    const draft = this.pendingDraft;
    this.pending = false;
    this.pendingDraft = undefined;
    this.post(draft);
  }

  /** R4: Focus Agent / Cmd+Escape; with `draft`, a Research Companion row. */
  request(draft?: string): void {
    if (this.ready) {
      this.post(draft);
      return;
    }
    this.pending = true;
    this.pendingDraft = draft ?? this.pendingDraft;
  }
}

/** Tell the workbench whether a Gateway client exists (`r4.signedIn`): the
 * tree views show "Sign in to R4" only when it is known to be false. */
export function publishSignedIn(run: RunCommand, signedIn: boolean): void {
  void run("setContext", SIGNED_IN_CONTEXT, signedIn);
}
