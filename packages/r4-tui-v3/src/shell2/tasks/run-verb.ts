/**
 * Running a verb's command (lane UX-S4, the mount): `verbCommand` says what
 * a verb means; this hands it to the one port that can do it. The port is
 * the app's: the bridge, the toast, the clipboard and the child Thread.
 *
 * Decided at integration (2026-11-27): shell2 does not import the classic
 * shell's platform adapter. Traces and the DAG are lane UX-S6b's viewers: a
 * port that has `view` opens one (2026-11-27).
 *
 * 2026-12-04 (shell2 parity J1): a durable job's stop and retry (`adapter`
 * commands) run the companion's own `/job cancel <id>` and `/job retry <id>`
 * (`r4/src/r4/tui/commands.py`) through `dispatch_slash_command`, the path a
 * typed `/job cancel` already took, and the toast is the first line the
 * command printed. Until then they answered "use the classic shell".
 */

import type { VerbCommand, VerbView } from "../menu/types";

export interface VerbPort {
  /** A bridge RPC; rejects when it fails. */
  request(method: string, params: Readonly<Record<string, string | boolean>>): Promise<unknown>;
  toast(text: string): void;
  copy(text: string): void;
  /** Show the Task's Thread (its log). */
  enter(taskId: string): void;
  /** Open a viewer for the verb (lane UX-S6b: `dag`, a job's `logs`, a
   * team-up's `report`; since 2026-12-24 a run's or a step's `logs`,
   * `traces` and `results`); false when the verb has none for this Task,
   * and the rows below apply. */
  view?(view: VerbView, taskId: string): boolean;
}

/** `dag` when a viewer port refused it. */
export const NO_DAG = "no graph for this task";

/** The companion command of a job action. */
export const JOB_SLASH: Readonly<Record<"cancelJob" | "retryJob", string>> = { cancelJob: "/job cancel", retryJob: "/job retry" };

/** A view verb no viewer took. Until 2026-12-24 this said `traces is not
 * in this preview yet (lane UX-S6b)`: a lane name is not a reason a user
 * can act on. It names the thing and what does work. */
export function noViewer(view: string): string {
  return `nothing to show for ${view === "dag" ? "the graph" : view} of this task: Enter opens what it has`;
}

function failure(method: string, err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return `${method} failed: ${(message.split("\n")[0] ?? "").trim()}`;
}

/** The first non-empty `output[].text` of a `dispatch_slash_command` reply,
 * on one line; "" when it printed nothing. */
export function firstOutputLine(reply: unknown): string {
  const output = typeof reply === "object" && reply !== null ? (reply as { output?: unknown }).output : undefined;
  if (!Array.isArray(output)) return "";
  for (const line of output) {
    const text = typeof line === "object" && line !== null ? (line as { text?: unknown }).text : undefined;
    const flat = typeof text === "string" ? text.replace(/\s+/gu, " ").trim() : "";
    if (flat !== "") return flat;
  }
  return "";
}

type Runner = (command: VerbCommand, port: VerbPort) => void;

const RUNNERS: Readonly<Record<VerbCommand["kind"], Runner>> = {
  rpc: (command, port) => {
    const { method, params, done, flags } = command as Extract<VerbCommand, { kind: "rpc" }>;
    port.request(method, flags === undefined ? params : { ...params, ...flags }).then(
      () => port.toast(done),
      (err: unknown) => port.toast(failure(method, err)),
    );
  },
  adapter: (command, port) => {
    const { action, id, done } = command as Extract<VerbCommand, { kind: "adapter" }>;
    port.toast(done);
    port.request("dispatch_slash_command", { command: `${JOB_SLASH[action]} ${id}` }).then(
      (reply) => port.toast(firstOutputLine(reply) || done),
      (err: unknown) => port.toast(failure(JOB_SLASH[action], err)),
    );
  },
  copy: (command, port) => {
    const { text, done } = command as Extract<VerbCommand, { kind: "copy" }>;
    port.copy(text);
    port.toast(done);
  },
  view: (command, port) => {
    const { view, taskId } = command as Extract<VerbCommand, { kind: "view" }>;
    if (port.view?.(view, taskId)) return;
    if (view === "logs") port.enter(taskId);
    else port.toast(port.view && view === "dag" ? NO_DAG : noViewer(view));
  },
  refused: (command, port) => port.toast((command as Extract<VerbCommand, { kind: "refused" }>).reason),
};

/** Run one command through `port`. Never throws; an RPC answers later. */
export function runVerb(command: VerbCommand, port: VerbPort): void {
  RUNNERS[command.kind](command, port);
}
