/**
 * Running a verb's command (lane UX-S4, the mount): `verbCommand` says what
 * a verb means; this hands it to the one port that can do it. The port is
 * the app's: the bridge, the toast, the clipboard and the child Thread.
 *
 * Decided at integration (2026-11-27): shell2 does not import the classic
 * shell's platform adapter, so a job's stop and retry (`adapter` commands)
 * answer with a toast until a bridge RPC exists for them. Traces and the DAG
 * are lane UX-S6b's viewers: a port that has `view` opens one (2026-11-27).
 */

import type { VerbCommand } from "../menu/types";

export interface VerbPort {
  /** A bridge RPC; rejects when it fails. */
  request(method: string, params: Readonly<Record<string, string>>): Promise<unknown>;
  toast(text: string): void;
  copy(text: string): void;
  /** Show the Task's Thread (its log). */
  enter(taskId: string): void;
  /** Open a viewer for the verb (lane UX-S6b: `dag`, a job's `logs`);
   * false when the verb has none for this Task, and the rows below apply. */
  view?(view: "logs" | "traces" | "dag", taskId: string): boolean;
}

/** `dag` when a viewer port refused it. */
export const NO_DAG = "no DAG for this task";

export const JOBS_NOT_WIRED = "jobs have no bridge action yet: use the classic shell to stop or retry a job";

function viewerLater(view: string): string {
  return `${view === "dag" ? "the DAG" : view} is not in this preview yet (lane UX-S6b)`;
}

function failure(method: string, err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return `${method} failed: ${(message.split("\n")[0] ?? "").trim()}`;
}

type Runner = (command: VerbCommand, port: VerbPort) => void;

const RUNNERS: Readonly<Record<VerbCommand["kind"], Runner>> = {
  rpc: (command, port) => {
    const { method, params, done } = command as Extract<VerbCommand, { kind: "rpc" }>;
    port.request(method, params).then(
      () => port.toast(done),
      (err: unknown) => port.toast(failure(method, err)),
    );
  },
  adapter: (_command, port) => port.toast(JOBS_NOT_WIRED),
  copy: (command, port) => {
    const { text, done } = command as Extract<VerbCommand, { kind: "copy" }>;
    port.copy(text);
    port.toast(done);
  },
  view: (command, port) => {
    const { view, taskId } = command as Extract<VerbCommand, { kind: "view" }>;
    if (port.view?.(view, taskId)) return;
    if (view === "logs") port.enter(taskId);
    else port.toast(port.view && view === "dag" ? NO_DAG : viewerLater(view));
  },
  refused: (command, port) => port.toast((command as Extract<VerbCommand, { kind: "refused" }>).reason),
};

/** Run one command through `port`. Never throws; an RPC answers later. */
export function runVerb(command: VerbCommand, port: VerbPort): void {
  RUNNERS[command.kind](command, port);
}
