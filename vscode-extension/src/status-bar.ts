/**
 * Status bar indicator: to which R4 server, as whom, and whether it answers
 * (the words are in status-bar-state.ts).
 *
 *   $(cloud)   R4: <source> · <account>   the server answers
 *   $(warning) R4: Cannot reach <source>  signed in, the server does not answer
 *   $(key)     R4: Sign in again          the sign-in has expired
 *   $(key)     R4: Sign in                not signed in
 *
 * A click opens the `R4 account` menu (src/commands/account.ts); signed out
 * or with an expired sign-in it signs in directly.
 */

import * as vscode from "vscode";
import { GatewayClient } from "./gateway-client";
import { AuthManager } from "./auth";
import { currentSourceName } from "./current-source";
import { listsReach, statusView, type Reach, type StatusInput } from "./status-bar-state";
import { StatuslineCommand } from "./statusline-command";
import type { LoadOutcome } from "./views/row-item";

/** What one list said at its last load; `doubted` once the server has answered a later probe. */
interface ListNote {
  reach: Reach;
  doubted: boolean;
}

export interface StatusBarOptions {
  /** True while the client is being made (activation, a sign-in, a source switch). */
  isConnecting?: () => boolean;
  /** Asks every list to load again; only a list on screen does. */
  reloadLists?: () => void;
  /** How long a list has to fail again before its earlier failure is forgotten. */
  graceMs?: number;
}

export class StatusBar implements vscode.Disposable {
  private readonly item: vscode.StatusBarItem;
  private readonly statusline: StatuslineCommand;
  private timer: ReturnType<typeof setInterval> | undefined;
  private _polling = false;
  /**
   * What each list said at its last load, by view. A failure is believed
   * until the server is next asked and answers: a list that is not on
   * screen never loads again, so it cannot take its own failure back.
   */
  private readonly notes = new Map<string, ListNote>();
  private recheck: ReturnType<typeof setTimeout> | undefined;
  /** How the server answered the last probe itself. */
  private probed: Reach | undefined;
  private hasClient = false;
  /** What the item shows now; undefined before the first probe. */
  private shown: Reach | undefined;
  private refreshing: Promise<void> | undefined;
  private again = false;

  constructor(
    private readonly auth: AuthManager,
    private readonly getClient: () => GatewayClient | undefined,
    private readonly options: StatusBarOptions = {},
  ) {
    this.item = vscode.window.createStatusBarItem(
      vscode.StatusBarAlignment.Left,
      50,
    );
    this.item.name = "R4 account";
    this.item.command = "r4.login";
    this.item.show();
    const statuslineItem = vscode.window.createStatusBarItem(
      "r4.statusline",
      vscode.StatusBarAlignment.Left,
      49,
    );
    statuslineItem.name = "R4 Status Line";
    this.statusline = new StatuslineCommand(statuslineItem);
  }

  /** How the server answered the last probe (the account menu offers retry when it did not). */
  get reach(): Reach | undefined {
    return this.shown;
  }

  /** False after a logout, or when a sign-in gave no client: the account menu then offers the sign-in alone. */
  get signedIn(): boolean {
    return this.hasClient;
  }

  /** What the item says now, for the account menu's first line. */
  get summary(): string {
    return typeof this.item.tooltip === "string" ? this.item.tooltip : "";
  }

  /** Start periodic health checks.  Idempotent — multiple calls are safe. */
  startPolling(intervalMs: number): void {
    if (this._polling) {
      return;
    }
    this.stopPolling();
    this._polling = true;
    void this.refresh();
    if (intervalMs > 0) {
      this.timer = setInterval(() => void this.poll(), intervalMs);
    }
  }

  stopPolling(): void {
    this._polling = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  /**
   * A tree view loaded its list, or failed to: when that list, or the lists
   * together, contradict what the item shows, the server is asked at once
   * instead of at the next poll (the item read "Connected" beside lists that
   * had just failed). One failing list beside others that loaded earlier is
   * reason enough to ask: the probe then says whether the server is down
   * or only that list is broken.
   */
  noteLoad(outcome: LoadOutcome, view = "list"): void {
    const reach = loadReach(outcome);
    this.notes.set(view, { reach, doubted: false });
    if (reach !== this.shown || this.listsSay() !== this.shown) void this.refresh();
  }

  private listsSay(): Reach {
    return listsReach([...this.notes.values()].map((note) => note.reach));
  }

  /**
   * Asks the server anew, forgetting what the lists said before: a retry,
   * a sign-in, a sign-out or another source. The lists on screen load again
   * and say what holds now.
   */
  ask(): Promise<void> {
    this.notes.clear();
    return this.refresh();
  }

  /**
   * The timed check. When the server answers although a list said it does
   * not, the lists are asked to load again; a failure that no list repeats
   * within the grace time is forgotten (the item stayed on "Cannot reach"
   * for as long as the R4 side bar was closed). A list refused as signed
   * out is not doubted here: the health route answers without a sign-in, so
   * the probe cannot take a refusal back; a renewed sign-in does (`ask`).
   */
  private async poll(): Promise<void> {
    await this.refresh();
    if (this.probed !== "ok" || this.recheck) return;
    const failed = [...this.notes.values()].filter((note) => note.reach === "unreachable");
    if (failed.length === 0) return;
    for (const note of failed) note.doubted = true;
    this.options.reloadLists?.();
    this.recheck = setTimeout(() => this.forgetDoubted(), this.options.graceMs ?? 3_000);
  }

  private forgetDoubted(): void {
    this.recheck = undefined;
    const doubted = [...this.notes].filter(([, note]) => note.doubted);
    for (const [view] of doubted) this.notes.delete(view);
    if (doubted.length > 0) void this.refresh();
  }

  /** One probe and one status-line process; a probe request meanwhile runs once more. */
  refresh(): Promise<void> {
    if (this.refreshing) {
      this.again = true;
      return this.refreshing;
    }
    const statusline = this.statusline.refresh();
    this.refreshing = Promise.allSettled([this.refreshLoop(), statusline])
      .then(async ([account]) => {
        if (this.again) await this.refreshLoop();
        if (account.status === "rejected") throw account.reason;
      })
      .finally(() => {
        this.refreshing = undefined;
      });
    return this.refreshing;
  }

  private async refreshLoop(): Promise<void> {
    do {
      this.again = false;
      this.show(await this.readState());
    } while (this.again);
  }

  private async readState(): Promise<StatusInput> {
    if (!(await this.auth.isConfigured())) return { configured: false, hasClient: false };
    const id = {
      configured: true,
      source: await currentSourceName(this.auth),
      account: await this.auth.getAccountName(),
      url: await this.auth.getGatewayUrl(),
    };
    const client = this.getClient();
    if (!client) return { ...id, hasClient: false, connecting: this.options.isConnecting?.() ?? false };
    // The probe answers for the server; lists that were just refused or
    // that all failed are believed over a probe that says all is well.
    this.probed = await client.probeHealth();
    return { ...id, hasClient: true, reach: this.probed === "ok" ? this.listsSay() : this.probed };
  }

  private show(input: StatusInput): void {
    const view = statusView(input);
    this.shown = input.reach;
    this.hasClient = input.hasClient;
    this.item.text = view.text;
    this.item.tooltip = view.tooltip;
    this.item.command = view.command;
    this.item.accessibilityInformation = { label: view.tooltip };
    this.item.backgroundColor = view.warning
      ? new vscode.ThemeColor("statusBarItem.warningBackground")
      : undefined;
  }

  dispose(): void {
    this.stopPolling();
    if (this.recheck) clearTimeout(this.recheck);
    this.statusline.dispose();
    this.item.dispose();
  }
}

/** What a list load implies for the item: reachable, refused as signed out, or no answer. */
function loadReach(outcome: LoadOutcome): Reach {
  if (outcome.ok) return "ok";
  if (outcome.status === 401) return "unauthorized";
  return outcome.status === undefined || outcome.status >= 500 ? "unreachable" : "ok";
}
