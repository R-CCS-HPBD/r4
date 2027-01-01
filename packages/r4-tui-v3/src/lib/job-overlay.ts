/**
 * The job overlay's content: one place for a job's attempts AND its details
 * (UX review 2026-12-30, tui-classic-rubric-19 and -23).
 *
 * Before: Enter on a job in the Work pane opened the attempt timeline, `l`
 * in the Infrastructure pane sent the details to the F9 tray under a
 * "loaded" message printed for a failed load too, and Enter there did
 * nothing. Now both keys in both panes open this overlay; each half says
 * for itself whether it loaded, and a load that failed altogether is a
 * message, not a selectable row beside "0 attempts".
 */

import { actions, workspace } from "../stores";
import { plainErrorRows } from "./error-words";
import { localTimeHHMMSS } from "./time";

export interface JobOverlayState {
  loading: boolean;
  jobId: string | null;
  /** The job's state as the timeline answered it ("" when it did not). */
  state: string;
  attempts: Array<Record<string, unknown>>;
  /** Plain-word rows of a failed timeline load; null when it loaded. */
  error: string | null;
  /** The job's description, one row per line. */
  details: string[];
  /** Plain-word rows of a failed details load; null when it loaded. */
  detailsError: string | null;
}

export interface JobOverlayRow {
  key: string;
  label: string;
  detail: string | null;
}

export function emptyJobOverlay(jobId: string | null = null, loading = false): JobOverlayState {
  return { loading, jobId, state: "", attempts: [], error: null, details: [], detailsError: null };
}

/** The job as the lists name it: `fx-job-1 (fx-train-job)`; the id alone
 * when the backend poll does not list it. */
export function jobDisplayName(jobId: string): string {
  const job = workspace.jobs.find((j) => j.id === jobId);
  return job?.type ? `${jobId} (${job.type})` : jobId;
}

/** Nothing of the job could be loaded. */
export function jobOverlayFailed(state: JobOverlayState): boolean {
  return !state.loading && state.error !== null && state.detailsError !== null;
}

export function jobOverlayTitle(state: JobOverlayState, targetId: string | null): string {
  const name = `Job ${jobDisplayName(targetId ?? "?")}`;
  if (state.loading) return `${name} — loading`;
  if (jobOverlayFailed(state)) return `${name} — could not load`;
  return state.state ? `${name} — ${state.state}` : name;
}

/** The message shown in place of rows when nothing loaded. The two raw
 * errors differ (bridge and CLI), so both stay readable. */
export function jobOverlayFailureText(state: JobOverlayState): string {
  return [state.error ?? "", state.detailsError ?? ""].filter(Boolean).join("\n\n");
}

const ATTEMPT_GLYPHS: Array<[string, string[]]> = [
  ["◐", ["running", "started", "submitted"]],
  ["✓", ["succeeded", "completed", "done"]],
  ["✗", ["failed", "error", "cancelled"]],
];

function attemptGlyph(state: string): string {
  return ATTEMPT_GLYPHS.find(([, states]) => states.includes(state.toLowerCase()))?.[0] ?? "•";
}

function attemptRow(attempt: Record<string, unknown>, i: number): JobOverlayRow {
  const state = String(attempt.state ?? attempt.status ?? "?");
  const started = localTimeHHMMSS(String(attempt.started_at ?? attempt.started ?? ""));
  const ended = localTimeHHMMSS(String(attempt.ended_at ?? attempt.ended ?? ""));
  const note = [attempt.error, attempt.detail].find((v) => typeof v === "string") as string | undefined;
  return {
    key: `attempt:${i}`,
    label: `${attemptGlyph(state)} attempt ${i + 1} · ${state} · ${started}${ended ? ` → ${ended}` : ""}`,
    detail: note ?? null,
  };
}

function noteRows(prefix: string, text: string): JobOverlayRow[] {
  return text.split("\n").map((label, i) => ({ key: `${prefix}${i}`, label, detail: null }));
}

function attemptRows(state: JobOverlayState): JobOverlayRow[] {
  if (state.error !== null) return noteRows("timeline-err", state.error);
  if (state.attempts.length === 0) return [{ key: "empty", label: "No attempts recorded.", detail: null }];
  return state.attempts.map(attemptRow);
}

function detailRows(state: JobOverlayState): JobOverlayRow[] {
  if (state.detailsError !== null) return noteRows("details-err", state.detailsError);
  if (state.details.length === 0) return [{ key: "details-empty", label: "The backend sent no details.", detail: null }];
  return state.details.map((label, i) => ({ key: `details:${i}`, label, detail: null }));
}

/** Rows of the overlay; none while nothing loaded (the overlay then shows
 * `jobOverlayFailureText` as a message). */
export function jobOverlayRows(state: JobOverlayState): JobOverlayRow[] {
  if (state.loading) return [{ key: "load", label: "loading…", detail: null }];
  if (jobOverlayFailed(state)) return [];
  return [
    { key: "head:attempts", label: "Attempts", detail: null },
    ...attemptRows(state),
    { key: "head:details", label: "Details", detail: null },
    ...detailRows(state),
  ];
}

export function jobOverlayFooter(state: JobOverlayState): string {
  return jobOverlayRows(state).length > 1 ? "↑↓ select · Esc close" : "Esc close";
}

const DETAIL_LINES = 40;

/**
 * The details half: the job's description from the active backend, as rows
 * or as the plain-word rows of the failure. A copy goes to the Activity
 * log's Output tab, as before.
 */
export async function loadJobDetails(jobId: string): Promise<Pick<JobOverlayState, "details" | "detailsError">> {
  const source = workspace.dataSource;
  if (!source?.getJobLogs) {
    return { details: [], detailsError: "This backend does not serve job details." };
  }
  try {
    const text = await source.getJobLogs(jobId, DETAIL_LINES);
    const details = text.split("\n").filter((line) => line.trim() && line.trim() !== "---").slice(-DETAIL_LINES);
    for (const line of details) actions.appendTerminalLine(line);
    actions.appendTerminalLine(`end of job details for ${jobId}`);
    return { details, detailsError: null };
  } catch (err) {
    actions.appendTerminalLine(`Job details for ${jobId} failed: ${err instanceof Error ? err.message : String(err)}`);
    return { details: [], detailsError: plainErrorRows(err, "Loading this job's details").join("\n") };
  }
}
