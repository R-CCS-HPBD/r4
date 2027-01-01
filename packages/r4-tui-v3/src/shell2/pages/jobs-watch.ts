/**
 * The project jobs this console saw (2026-12-25, teams RES-1, RES-2, RES-3,
 * knowledge K2). `/project plan|readiness|run|import|init|verify` start a
 * job in the bridge; its `project_job_event` lines say how it goes and carry
 * its result. The pages need three things of them: which jobs run now, the
 * last readiness report of a project, and the end of the one a page waits
 * for. No clock, no bridge: the app hands each event in (`note`).
 */

import { type Rec, isRec, rec, text } from "./read";

export type JobPhase = "started" | "done" | "error" | "cancelled";

export interface ProjectJob {
  id: string;
  operation: string;
  /** The session's project when the job was first heard of. */
  project: string;
  phase: JobPhase;
  /** Why it failed, one line; "" else. */
  error: string;
  result: unknown;
}

const PHASES: ReadonlySet<string> = new Set<JobPhase>(["started", "done", "error", "cancelled"]);
/** Ended jobs kept; a running one is never dropped. */
export const JOBS_KEPT = 12;
/** How long a page waits for the end of a job it started. */
export const JOB_WAIT_MS = 180_000;
export const JOB_SLOW = "no answer yet: the job goes on, and /log says how it ends";
export const JOB_LOST = "the agent restarted: the job is gone";

/** One event as a job, or null (`progress`, an event with no id). */
export function jobOf(raw: unknown, project: string): ProjectJob | null {
  if (!isRec(raw)) return null;
  const [id, phase] = [text(raw.jobId), text(raw.phase)];
  if (id === "" || !PHASES.has(phase)) return null;
  return { id, operation: text(raw.operation), project, phase: phase as JobPhase, error: phase === "error" ? text(raw.error) || text(raw.message) : "", result: raw.result };
}

/** The loop a finished `/project run` started; "" for any other event. */
export function startedLoop(raw: unknown): string {
  const event = rec(raw);
  return event.phase === "done" && event.operation === "run" ? text(rec(event.result).loop_id) : "";
}

type Waiter = (job: ProjectJob | null) => void;

export class ProjectJobs {
  /** Oldest first. */
  private jobs: ProjectJob[] = [];
  private readonly checks = new Map<string, Rec>();
  private readonly waiters = new Map<string, Waiter>();

  /** Take one event; the job as it stands now, or null for no job event. */
  note(raw: unknown, project: string): ProjectJob | null {
    const next = jobOf(raw, project);
    if (next === null) return null;
    const known = this.jobs.find((one) => one.id === next.id);
    const job = known === undefined ? next : { ...next, project: known.project };
    this.jobs = this.trimmed([...this.jobs.filter((one) => one.id !== job.id), job]);
    this.keepCheck(job);
    if (job.phase !== "started") this.settle(job.id, job);
    return job;
  }

  private trimmed(jobs: ProjectJob[]): ProjectJob[] {
    let spare = jobs.filter((one) => one.phase !== "started").length - JOBS_KEPT;
    return jobs.filter((one) => one.phase === "started" || spare-- <= 0);
  }

  private keepCheck(job: ProjectJob): void {
    if (job.operation !== "readiness" || job.phase !== "done" || !isRec(job.result)) return;
    this.checks.set(text(job.result.project_id) || job.project, job.result);
  }

  private settle(id: string, job: ProjectJob | null): void {
    this.waiters.get(id)?.(job);
  }

  /** The jobs of a project, newest first. */
  of(project: string): ProjectJob[] {
    return this.jobs.filter((one) => one.project === project).reverse();
  }

  /** The last report of `/project readiness` for the project, or null. */
  lastCheck(project: string): Rec | null {
    return this.checks.get(project) ?? null;
  }

  /** A page waits for this job: its result is that page's to show. */
  awaited(id: string): boolean {
    return this.waiters.has(id);
  }

  /** The end of a job. It may have come before the reply that named it. It
   * rejects after `ms`, and when the bridge it ran in is gone. */
  wait(id: string, ms = JOB_WAIT_MS): Promise<ProjectJob> {
    const known = this.jobs.find((one) => one.id === id);
    if (known !== undefined && known.phase !== "started") return Promise.resolve(known);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => done(() => reject(new Error(JOB_SLOW))), ms);
      const done = (end: () => void): void => {
        clearTimeout(timer);
        // Kept until the next task: the printer of job results asks `awaited` for the same event.
        setTimeout(() => this.waiters.delete(id), 0);
        end();
      };
      this.waiters.set(id, (job) => done(() => (job === null ? reject(new Error(JOB_LOST)) : resolve(job))));
    });
  }

  /** The bridge process ended: nothing it ran goes on. */
  lost(): void {
    this.jobs = this.jobs.map((one) => (one.phase === "started" ? { ...one, phase: "error", error: JOB_LOST } : one));
    for (const id of [...this.waiters.keys()]) this.settle(id, null);
  }
}
