/**
 * Per-step run detail of a workflow execution (shell2 parity D7,
 * 2026-12-04): wall time, measured GPU seconds, the Slurm job id and the
 * error of each step, and the cost line that sums only measured steps.
 *
 * A pure re-implementation of `mapExecutionSteps` and `costSummary` of the
 * classic `components/workflow-exec-overlay.tsx` (which keeps its own copy:
 * a classic component is not edited for shell2). Same rules: the steps come
 * from `execution.results.steps`, else `execution.steps` (a map or a list,
 * at most 32); a field the record lacks stays undefined; GPU time is the
 * `extra.slurm.gpu_seconds` the step executor stamped (sacct), never
 * approximated (ADR-067). Nothing here reads a store, a clock or a theme.
 */

/** One step's detail as the record has it. */
export interface ExecStepDetail {
  name: string;
  /** The status word as sent; `?` when absent. */
  status: string;
  elapsedSeconds?: number;
  gpuSeconds?: number;
  /** The Slurm job id (`extra.slurm.job_id`). */
  jobId?: string;
  /** `error`, else `stderr_tail`. */
  error?: string;
}

export interface ExecCost {
  /** Sum of the measured GPU seconds. */
  measuredGpuSeconds: number;
  /** Completed steps that carry no measurement. */
  unmeasured: number;
}

/** At most this many step rows are read (the classic overlay's cap). */
export const EXEC_STEPS_MAX = 32;

/** The words of a completed step (the classic `statusForStep` "completed" bucket). */
const COMPLETED_WORDS: ReadonlySet<string> = new Set(["completed", "succeeded", "success", "ok", "done", "finished"]);

type Rec = Record<string, unknown>;

function asRec(value: unknown): Rec | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Rec) : undefined;
}

function finite(value: unknown): number | undefined {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN;
  return Number.isFinite(n) ? n : undefined;
}

function textOf(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** The raw step records with their key: a list by index, a map by name. */
function rawSteps(execution: Rec): Array<[string, Rec]> {
  const raw = asRec(execution.results)?.steps ?? execution.steps;
  if (Array.isArray(raw)) return raw.map((value, index) => [String(index), asRec(value) ?? {}]);
  const map = asRec(raw);
  return map === undefined ? [] : Object.entries(map).map(([key, value]) => [key, asRec(value) ?? {}]);
}

/** The first value of `values` that `read` accepts. */
function firstOf<T>(read: (value: unknown) => T | undefined, ...values: unknown[]): T | undefined {
  for (const value of values) {
    const got = read(value);
    if (got !== undefined) return got;
  }
  return undefined;
}

function stepDetail(key: string, step: Rec): ExecStepDetail {
  const slurm = asRec(asRec(step.extra)?.slurm) ?? {};
  const detail: ExecStepDetail = {
    name: firstOf(textOf, step.name, step.step_name, key) as string,
    status: firstOf(textOf, step.status, "?") as string,
    elapsedSeconds: firstOf(finite, slurm.elapsed_seconds, step.elapsed_seconds),
    gpuSeconds: finite(slurm.gpu_seconds),
    jobId: textOf(slurm.job_id),
    error: firstOf(textOf, step.error, step.stderr_tail),
  };
  return Object.fromEntries(Object.entries(detail).filter(([, value]) => value !== undefined)) as unknown as ExecStepDetail;
}

/** The step rows of an execution record (`workflow.detail`'s `execution`). */
export function mapExecutionSteps(execution: unknown): ExecStepDetail[] {
  const record = asRec(execution);
  if (record === undefined) return [];
  return rawSteps(record)
    .slice(0, EXEC_STEPS_MAX)
    .map(([key, step]) => stepDetail(key, step));
}

/** Measured GPU seconds, and how many completed steps carry none. */
export function costSummary(rows: readonly ExecStepDetail[]): ExecCost {
  let measured = 0;
  let unmeasured = 0;
  for (const row of rows) {
    if (row.gpuSeconds !== undefined) measured += row.gpuSeconds;
    else if (COMPLETED_WORDS.has(row.status.toLowerCase())) unmeasured += 1;
  }
  return { measuredGpuSeconds: measured, unmeasured };
}

/** The cost line of the classic overlay, or "" when there is nothing to say. */
export function costLine(cost: ExecCost): string {
  const unmeasured = `${cost.unmeasured} completed step(s) unmeasured`;
  if (cost.measuredGpuSeconds > 0) {
    const tail = cost.unmeasured > 0 ? ` · ${unmeasured}` : "";
    return `cost (sacct-measured): gpu ${cost.measuredGpuSeconds.toFixed(1)}s${tail}`;
  }
  return cost.unmeasured > 0 ? `cost: ${unmeasured} (sacct stamp absent — never approximated)` : "";
}

/** A step's detail tail: `12s · gpu 3.0s · job 4711 · <error>`; "" for none. */
export function stepDetailText(row: Pick<ExecStepDetail, "elapsedSeconds" | "gpuSeconds" | "jobId" | "error">): string {
  const bits: string[] = [];
  if (row.elapsedSeconds !== undefined) bits.push(`${Math.round(row.elapsedSeconds)}s`);
  if (row.gpuSeconds !== undefined) bits.push(`gpu ${row.gpuSeconds.toFixed(1)}s`);
  if (row.jobId !== undefined) bits.push(`job ${row.jobId}`);
  if (row.error !== undefined) bits.push(row.error.replace(/\s+/gu, " ").trim());
  return bits.join(" · ");
}
