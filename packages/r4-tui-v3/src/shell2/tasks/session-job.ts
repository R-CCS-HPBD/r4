/**
 * Which `get_job` row is a job of this session (UX review 2026-12-30,
 * finding tui-next persona-12). Pure.
 *
 * `get_job` answers two kinds of job with one shape (`{ job }`): a durable
 * job of the service, and a job the agent started in this session, which
 * the companion's job manager keeps (`r4/src/r4/companion/job_manager.py`:
 * `id`, `pid`, `status`, `started_at`, `log_path`, `task_description`).
 * The durable answer always has `attempts` (`_durable_job`).
 *
 * The two are not the same thing to the console. A session job is stopped
 * with `stop_job` and cannot be retried; the durable list
 * (`jobs.durable.list`) never names it. So it is not a Task: Tasks would
 * offer it the durable `/job cancel`, which stops nothing, and the next
 * durable list would mark it `no longer listed by the server` while it
 * runs. It is listed in Compute and by `/bg`, and its page has its verbs
 * (`viewers/run-verbs.ts`).
 */

const SESSION_FIELDS = ["task_description", "log_path", "pid"] as const;

/** `job` (the `job` of a `get_job` reply) is the job manager's row. */
export function isSessionJobRow(job: unknown): boolean {
  if (typeof job !== "object" || job === null || Array.isArray(job)) return false;
  if (Array.isArray((job as { attempts?: unknown }).attempts)) return false;
  return SESSION_FIELDS.some((key) => Object.hasOwn(job, key));
}
