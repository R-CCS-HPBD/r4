/**
 * Background work of this console, for `/bg` (audit slash.md A13,
 * 2026-12-24). The classic shell kept it in its store
 * (`workspace.backgroundTasks`), which shell2 never fills: `/bg` answered
 * "no background work" while a `!cmd` was running. This is shell2's own
 * list: the app notes a `!cmd` when it starts and when it ends; a
 * backgrounded turn is noted the same way by whoever backgrounds one.
 * Framework-free; the lines are in the classic `/bg` layout.
 */

export type BackgroundKind = "shell" | "turn";
export type BackgroundStatus = "running" | "done" | "failed" | "stopped";

export interface BackgroundTask {
  id: number;
  kind: BackgroundKind;
  /** What runs, as it may be shown: the caller masks a secret first. */
  label: string;
  status: BackgroundStatus;
  startedAt: number;
  endedAt?: number;
  detail?: string;
}

/** What `/bg` reads of a shell command's result. */
export interface ShellEnd {
  exitCode: number | null;
  interrupted?: boolean;
}

function shellStatus(result: ShellEnd | null): Exclude<BackgroundStatus, "running"> {
  if (result?.interrupted) return "stopped";
  return result?.exitCode === 0 ? "done" : "failed";
}

/** Finished work kept for `/bg`; running work is never dropped. */
export const BACKGROUND_KEPT = 20;

export const NO_BACKGROUND = "no background work: `!cmd` runs a command while you go on typing";

export class BackgroundWork {
  private tasks: BackgroundTask[] = [];
  private next = 1;

  /** Note work that started; the answer is its id for `finish`. */
  start(kind: BackgroundKind, label: string, at: number): number {
    const id = this.next;
    this.next += 1;
    this.tasks = this.trimmed([...this.tasks, { id, kind, label, status: "running", startedAt: at }]);
    return id;
  }

  finish(id: number, status: Exclude<BackgroundStatus, "running">, at: number, detail?: string): void {
    this.tasks = this.trimmed(this.tasks.map((task) => (task.id === id ? { ...task, status, endedAt: at, ...(detail ? { detail } : {}) } : task)));
  }

  /** A `!cmd` that starts: `echo` is its masked echo (its first line is
   * the label). `ended` takes its result, or null when it threw. */
  shell(echo: string, at: number): { ended(result: ShellEnd | null, at: number): void } {
    const id = this.start("shell", echo.split("\n")[0] ?? "", at);
    return { ended: (result, done) => this.finish(id, shellStatus(result), done, result ? `exit ${result.exitCode}` : undefined) };
  }

  /** A turn sent to the background with Ctrl+B (keys C2, 2026-12-25); the
   * answer takes how it ended. */
  turn(message: string, at: number, clock: () => number = Date.now): (status: Exclude<BackgroundStatus, "running">) => void {
    const id = this.start("turn", (message.split("\n")[0] ?? "").trim(), at);
    return (status) => this.finish(id, status, clock());
  }

  /** Oldest first. */
  list(): readonly BackgroundTask[] {
    return this.tasks;
  }

  /** Every running task, and the newest finished ones. */
  private trimmed(tasks: BackgroundTask[]): BackgroundTask[] {
    const finished = tasks.filter((task) => task.status !== "running");
    const dropped = new Set(finished.slice(0, Math.max(0, finished.length - BACKGROUND_KEPT)).map((task) => task.id));
    return tasks.filter((task) => !dropped.has(task.id));
  }
}

function taskLine(task: BackgroundTask, now: number): string {
  const seconds = Math.max(0, Math.round(((task.endedAt ?? now) - task.startedAt) / 1000));
  const detail = task.detail ? `  — ${task.detail}` : "";
  return `${task.status.padEnd(9)} ${task.kind.padEnd(5)} ${seconds}s  ${task.label}${detail}`;
}

/** `/bg`: the newest first, as the classic shell lists them. */
export function backgroundLines(tasks: readonly BackgroundTask[], now: number): string[] {
  if (tasks.length === 0) return [NO_BACKGROUND];
  return [`background work (${tasks.length}):`, ...[...tasks].reverse().map((task) => taskLine(task, now))];
}

// ── the session's jobs (2026-12-30, UX review persona-12) ───────────────────

/** Where a listed job opens. */
export const JOBS_OPEN_HINT = "/compute lists them: enter opens one";

function jobText(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/gu, " ").trim() : "";
}

function sessionJobLine(entry: unknown): string | null {
  if (typeof entry !== "object" || entry === null) return null;
  const job = entry as Record<string, unknown>;
  const id = jobText(job.id);
  if (id === "") return null;
  const what = jobText(job.task_description);
  return `${(jobText(job.status) || "unknown").padEnd(9)} job   ${id}${what === "" ? "" : `  ${what}`}`;
}

/** One line per job of `list_jobs` (`{ jobs: [{ id, status,
 * task_description }] }`), in the layout of `backgroundLines`; [] for a
 * reply without jobs. */
export function sessionJobLines(reply: unknown): string[] {
  const jobs = typeof reply === "object" && reply !== null ? (reply as Record<string, unknown>).jobs : undefined;
  return (Array.isArray(jobs) ? jobs : []).map(sessionJobLine).filter((line): line is string => line !== null);
}

/** `/bg` with the session's jobs under the console's own work. With jobs
 * and no work of its own the page does not say `no background work`. */
export function withSessionJobs(own: readonly string[], jobs: readonly string[]): string[] {
  if (jobs.length === 0) return [...own];
  const head = own.length === 1 && own[0] === NO_BACKGROUND ? [] : [...own, ""];
  return [...head, `jobs of this session (${jobs.length}) · ${JOBS_OPEN_HINT}`, ...jobs];
}
