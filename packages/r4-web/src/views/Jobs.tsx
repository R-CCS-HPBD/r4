/**
 * Jobs: the work the platform runs for the caller, as `/gw/jobs` lists it.
 *
 * A job opens to its details: its attempts (`/gw/jobs/{id}`) and, for a job
 * of a workflow run, the way to that run's outputs and logs. Loading, failed
 * and empty are separate displays; an absent field is blank, never made up.
 */

import { useState } from "react";
import { Link } from "react-router-dom";
import { runOutputsPath } from "../companion/runLink";
import { NO_VALUE, jobTypeWord, type Failure } from "../companion/format";
import { LoadError, Purpose } from "../components/LoadError";
import { Shell } from "../components/Shell";
import { Status, Time } from "../components/Status";
import { gatewayJson, useLoad, type Load } from "../components/useLoad";

export interface JobRow {
  job_id: string;
  job_type: string;
  status: string;
  project_id?: string | null;
  user_id?: string | null;
  venue?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  parent_job_id?: string | null;
  fan_out_child_job_ids?: string[] | null;
  spec?: Record<string, unknown> | null;
}

interface JobAttempt {
  attempt_id: string;
  attempt_no?: number | null;
  status?: string | null;
  started_at?: string | null;
  ended_at?: string | null;
  exit_reason?: string | null;
  status_detail?: string | null;
}

interface JobsResponse {
  jobs: JobRow[];
  total?: number;
}

type AttemptsState =
  | { status: "loading" }
  | { status: "failed"; failure: Failure; retrying: boolean }
  | { status: "ready"; attempts: JobAttempt[]; runId: string };

/** The workflow run a job belongs to, when the job says so. */
export function jobRunId(job: { spec?: Record<string, unknown> | null }): string {
  const id = job.spec?.execution_id;
  return typeof id === "string" ? id : "";
}

function AttemptRows({ attempts }: { attempts: JobAttempt[] }) {
  if (attempts.length === 0) return <p>No attempt has started yet.</p>;
  return (
    <div className="r4-table-wrap">
      <table className="r4-table" aria-label="Attempts">
        <thead>
          <tr><th>Attempt</th><th>Status</th><th>Started</th><th>Ended</th><th>How it ended</th></tr>
        </thead>
        <tbody>
          {attempts.map((attempt, index) => (
            <tr key={attempt.attempt_id}>
              <td>{attempt.attempt_no ?? index + 1}</td>
              <td><Status value={attempt.status} /></td>
              <td><Time value={attempt.started_at} /></td>
              <td><Time value={attempt.ended_at} /></td>
              <td className="r4-wrap">{attempt.exit_reason ?? attempt.status_detail ?? ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function JobAttempts({ state, onRetry }: { state: AttemptsState; onRetry: () => void }) {
  if (state.status === "loading") return <p role="status">Loading attempts…</p>;
  if (state.status === "failed") {
    return <LoadError failure={state.failure} onRetry={onRetry} retrying={state.retrying} />;
  }
  return <AttemptRows attempts={state.attempts} />;
}

/** Whether the job's run is known: the list's row or the server's detail said. */
type RunKnown = "yes" | "asking" | "no";

function runKnown(job: JobRow, state: AttemptsState): RunKnown {
  if (job.spec || state.status === "ready") return "yes";
  return state.status === "loading" ? "asking" : "no";
}

function JobWithoutRun({ known }: { known: RunKnown }) {
  if (known === "yes") {
    return <p>This job has no workflow run; logs are not available in this console.</p>;
  }
  if (known === "asking") return <p role="status">Looking for the run of this job…</p>;
  return (
    <p>
      Whether this job belongs to a workflow run could not be read. Recent runs are listed
      under <Link to="/media" className="r4-link">Workflows</Link>, each with its job.
    </p>
  );
}

function JobRun({ runId, known }: { runId: string; known: RunKnown }) {
  if (!runId) return <JobWithoutRun known={known} />;
  return (
    <p className="r4-actions">
      <span>Run <code>{runId}</code></span>
      <Link className="r4-action" to={runOutputsPath(runId)}>
        Outputs and logs
      </Link>
    </p>
  );
}

type JobWithAttempts = JobRow & { attempts?: JobAttempt[] | null };

function attemptsState(load: Load<JobWithAttempts>): AttemptsState {
  if (load.failure) return { status: "failed", failure: load.failure, retrying: load.retrying };
  if (!load.data) return { status: "loading" };
  return { status: "ready", attempts: load.data.attempts ?? [], runId: jobRunId(load.data) };
}

/** What is known about one job: the list's row, then its attempts from the server. */
export function JobDetail({ job }: { job: JobRow }) {
  const load = useLoad<JobWithAttempts>(
    "The attempts of this job could not be loaded",
    (signal) => gatewayJson(`/gw/jobs/${encodeURIComponent(job.job_id)}`, signal),
    job.job_id,
  );
  const state = attemptsState(load);
  const runId = jobRunId(job) || (state.status === "ready" ? state.runId : "");
  return (
    <section aria-label={`Details of job ${job.job_id}`} className="r4-job-detail" data-focus-after-load>
      <dl className="r4-facts">
        <div><dt>Type</dt><dd>{jobTypeWord(job.job_type)}</dd></div>
        <div><dt>Status</dt><dd><Status value={job.status} /></dd></div>
        <div><dt>Site</dt><dd>{job.venue || NO_VALUE}</dd></div>
        <div><dt>Created</dt><dd><Time value={job.created_at} /></dd></div>
        <div><dt>Updated</dt><dd><Time value={job.updated_at} /></dd></div>
      </dl>
      <h3>Outputs and logs</h3>
      <JobRun runId={runId} known={runKnown(job, state)} />
      <h3>Attempts</h3>
      <JobAttempts state={state} onRetry={load.retry} />
    </section>
  );
}

const COLUMNS = ["Job ID", "Type", "Status", "Project", "Site", "Created", "Parent", "Children"];

interface JobToggleProps {
  job: JobRow;
  open: boolean;
  onToggle: () => void;
}

const detailIdOf = (job: JobRow) => `job-detail-${job.job_id}`;

/** The identifier is the control that opens the job. */
function JobToggle({ job, open, onToggle }: JobToggleProps) {
  return (
    <button
      type="button"
      className="r4-row-toggle"
      aria-expanded={open}
      aria-controls={open ? detailIdOf(job) : undefined}
      aria-label={`${open ? "Hide" : "Show"} details of job ${job.job_id}`}
      onClick={onToggle}
    >
      <span aria-hidden="true">{open ? "▾" : "▸"}</span> {job.job_id}
    </button>
  );
}

function JobTableRow({ job, open, onToggle }: JobToggleProps) {
  return (
    <>
      <tr>
        <td className="r4-id"><JobToggle job={job} open={open} onToggle={onToggle} /></td>
        <td>{jobTypeWord(job.job_type)}</td>
        <td><Status value={job.status} /></td>
        <td>{job.project_id ?? ""}</td>
        <td>{job.venue ?? ""}</td>
        <td className="r4-nowrap">{job.created_at ? <Time value={job.created_at} /> : ""}</td>
        <td className="r4-id">{job.parent_job_id ?? ""}</td>
        <td className="r4-id">{job.fan_out_child_job_ids?.join(", ") ?? ""}</td>
      </tr>
      {open ? (
        <tr id={detailIdOf(job)} className="r4-detail-row">
          <td colSpan={COLUMNS.length}><JobDetail job={job} /></td>
        </tr>
      ) : null}
    </>
  );
}

function JobsTable({ rows }: { rows: JobRow[] }) {
  const [openId, setOpenId] = useState("");
  return (
    <div className="r4-table-wrap">
      <table className="r4-table">
        <thead>
          <tr>{COLUMNS.map((column) => <th key={column}>{column}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((job) => (
            <JobTableRow
              key={job.job_id}
              job={job}
              open={openId === job.job_id}
              onToggle={() => setOpenId((current) => (current === job.job_id ? "" : job.job_id))}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function JobsEmpty() {
  return (
    <p data-testid="jobs-empty">
      No jobs yet. Start one from{" "}
      <Link to="/media" style={{ color: "#38bdf8", textDecoration: "underline" }}>Workflows</Link>.
    </p>
  );
}

function JobsBody({ load }: { load: Load<JobRow[]> }) {
  if (load.failure) return <LoadError failure={load.failure} onRetry={load.retry} retrying={load.retrying} />;
  if (load.data === null) return <p role="status">Loading jobs…</p>;
  if (load.data.length === 0) return <JobsEmpty />;
  return <JobsTable rows={load.data} />;
}

export function Jobs() {
  const load = useLoad<JobRow[]>("The jobs could not be loaded", async (signal) =>
    (await gatewayJson<JobsResponse>("/gw/jobs?limit=100", signal)).jobs ?? []);
  return (
    <Shell title="Jobs">
      <div className="r4-page">
        <Purpose>Work the platform is running or has run for you. Open a job for its details.</Purpose>
        <JobsBody load={load} />
      </div>
    </Shell>
  );
}
