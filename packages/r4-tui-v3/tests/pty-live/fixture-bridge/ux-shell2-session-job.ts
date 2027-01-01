/**
 * The session's background job of the pages scenario, readable (UX review
 * 2026-12-30, finding tui-next persona-12).
 *
 * The pages scenario lists one job of the session (`list_jobs`: `job-1`,
 * `pages.ts`) and answers `job not found` when it is read, so a journey
 * could only show a job that cannot be opened. A real bridge reads a
 * session job by id, has the end of its output and stops it
 * (`r4/src/r4/companion/ui/bridge_server.py` `get_job`, `get_job_log`,
 * `stop_job`; the row is the job manager's: `id`, `status`,
 * `task_description`, `created_at`).
 *
 * Opt-in with `R4_PTY_FIXTURE_SESSION_JOB=1`: `job-1` then answers those
 * three calls, and `list_jobs` says its state after a stop. Unset, nothing
 * changes, so journeys recorded before keep their frames. Every other job
 * id goes to the handler that was there (`fallback`).
 */

type Json = Record<string, unknown>;
type Handler = (params: Json) => unknown;

const ON = process.env.R4_PTY_FIXTURE_SESSION_JOB === "1";
export const SESSION_JOB_ID = "job-1";
const LOG = ["epoch 1 · loss 0.42", "epoch 2 · loss 0.31", "epoch 3 · loss 0.27"].join("\n");

let status = "running";

function row(): Json {
  return { id: SESSION_JOB_ID, status, task_description: "train the picker", created_at: "2025-10-20T00:00:00Z" };
}

function isOurs(params: Json): boolean {
  return String(params.job_id ?? "") === SESSION_JOB_ID;
}

function stop(params: Json): Json {
  const stopped = isOurs(params) && status === "running";
  if (stopped) status = "stopped";
  return { stopped, job_id: String(params.job_id ?? "") };
}

/** The handlers this module adds when its switch is on; `fallback` reads
 * every other job. */
export function sessionJobHandlers(fallback: Handler | undefined): Record<string, Handler> {
  if (!ON) return {};
  return {
    list_jobs: () => ({ jobs: [row()] }),
    get_job: (params) => {
      if (isOurs(params)) return { job: row() };
      if (fallback) return fallback(params);
      throw new Error(`job not found: ${String(params.job_id ?? "")}`);
    },
    get_job_log: (params) => ({ log: isOurs(params) ? LOG : "", job_id: String(params.job_id ?? "") }),
    stop_job: stop,
  };
}
