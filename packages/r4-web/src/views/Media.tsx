/**
 * Live per-run workflow output review (D-73).
 *
 * The execution outputs manifest is the sole source of rows and playback
 * candidate metadata. Missing optional values stay blank or explicitly
 * unavailable; the view never derives a storage or playback location.
 */

import * as React from "react";
import { useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { Shell } from "../components/Shell";
import { Tabs, type TabItem } from "../components/Tabs";
import { Status, Time } from "../components/Status";
import { failureText } from "../companion/format";
import { runIdFromAddress } from "../companion/runLink";
import { ChunkedRun, PlannedChunks } from "./ChunkedRun";
import { LocalInputPanel } from "./LocalInput";
import { Sources } from "./Sources";
import {
  fetchRecentExecutions,
  type RecentExecution,
  type RecentExecutionPage,
} from "../companion/mediaOutputs";
import {
  fetchExecutionOutputs,
  outputDownloadUrl,
  playbackReviewUrl,
  type ExecutionOutput,
  type ExecutionOutputsManifest,
  type PlaybackCandidate,
} from "../companion/media";
import {
  listMediaTree,
  listMediaTreeRecursive,
  type MediaTreeEntry,
  type MediaTreeLevel,
} from "../companion/mediaTree";
import {
  listMediaReviewHistory,
  mediaReviewDownloadUrl,
  type MediaReviewHistoryEntry,
} from "../companion/mediaReviewHistory";
import {
  getSelectedProject,
  PROJECT_SELECTION_CHANGE_EVENT,
  type ProjectSelectionChangeDetail,
} from "../companion/project";
import {
  commitWorkflow,
  planWorkflow,
  type WorkflowCommitResult,
  type WorkflowErrors,
  type WorkflowInput,
  type WorkflowLogs,
  type WorkflowPlan,
} from "../companion/workflowRuns";
import * as workflowRuns from "../companion/workflowRuns";
import {
  fetchWorkflowPackage,
  type WorkflowPackage,
  type WorkflowSelection,
} from "../companion/workflowDefinition";
import { listWorkflows } from "../companion/workflowCatalog";
import { fillInputTemplate, workflowInputFields } from "../companion/workflowInputs";
import { CommitSummary, PLAN_HEADING_ID, PlanSummary, planTitle, RUN_STARTED_ID } from "./RunSummary";
import {
  TEMPLATE_ERROR_ID,
  WORKFLOW_NAMES_LIST_ID,
  WORKFLOW_VERSIONS_LIST_ID,
  WorkflowCatalogNote,
  WorkflowInputList,
  WorkflowNameOptions,
  WorkflowVersionOptions,
  type WorkflowCatalogState,
} from "./RunInputs";
import { committedChunks } from "../companion/workflowBatch";
import {
  applyWorkflowSelection,
  type WorkflowSelectionDeclaration,
} from "../companion/workflowSelection";

/** Direct hook-only test renderers have no mounted component or React dispatcher. */
function useProjectSelectionEffect(effect: () => void | (() => void), deps: unknown[]): void {
  if (typeof React.useEffect !== "function") return;
  try {
    React.useEffect(effect, deps);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const noDispatcher = message.includes("Invalid hook call")
      || message.includes("dispatcher.useEffect");
    const shallowRenderer = typeof document === "undefined";
    if (!noDispatcher || !shallowRenderer) throw error;
  }
}

/**
 * Run `onChange` when another project is selected in the title bar. The
 * callback of the first render is kept: pass one that uses setters and refs only.
 */
function useProjectChanged(onChange: () => void): void {
  useProjectSelectionEffect(() => {
    globalThis.addEventListener(PROJECT_SELECTION_CHANGE_EVENT, onChange);
    return () => globalThis.removeEventListener(PROJECT_SELECTION_CHANGE_EVENT, onChange);
  }, []);
}

const OUTPUTS_HEADING_ID = "media-outputs-heading";
const PROJECT_BUCKET_HEADING_ID = "project-bucket-heading";
const RUN_ERROR_ID = "workflow-run-error";
const WORKFLOW_NAME_ID = "workflow-name";
const RUN_ID_FIELD_ID = "execution-id";
const RUN_ID_ERROR_ID = "execution-id-error";
const WORKFLOW_NAME_ERROR_ID = "workflow-name-error";
const NAME_REQUIRED = "Enter a workflow name.";

/** Bring a note beside a control into view; focus stays on the control. */
function revealNote(id: string): void {
  if (typeof document === "undefined") return;
  document.getElementById(id)?.scrollIntoView({ block: "nearest" });
}

/** A field the user still has to fill keeps (or gets back) the focus. */
function focusField(id: string): void {
  if (typeof document === "undefined") return;
  document.getElementById(id)?.focus();
}

/** Move focus, and the view, to the result of an action the user just took. */
function focusResult(id: string): void {
  if (typeof document === "undefined") return;
  const target = document.getElementById(id);
  if (!target) return;
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: "start" });
}

function selectedProject(): string {
  return typeof localStorage === "undefined" ? "default" : getSelectedProject();
}

function requestError(error: unknown, fallback = "Workflow outputs request failed."): string {
  return error instanceof Error ? error.message : fallback;
}

function parseWorkflowParameters(value: string): WorkflowInput {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch (error) {
    throw new Error("Workflow parameters must be valid JSON.", { cause: error });
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Workflow parameters must be a JSON object.");
  }
  return parsed as WorkflowInput;
}

function workflowInput(parameters: WorkflowInput, version: string): WorkflowInput {
  const input: WorkflowInput = { parameters };
  const trimmedVersion = version.trim();
  if (trimmedVersion) input.version = trimmedVersion;
  return input;
}

function parseSelectedRefs(value: string): string[] {
  return value.split(/\r?\n/).map((ref) => ref.trim()).filter((ref) => ref.length > 0);
}

function parametersWithSelection(
  parameters: WorkflowInput,
  version: string,
  selection: WorkflowSelection | null,
  selectionLoaded: boolean,
  selectedRefs: string,
  inputBatch: string,
  explicitSelectionDigest: string,
): WorkflowInput {
  const input = workflowInput(parameters, version);
  const refs = parseSelectedRefs(selectedRefs);
  if (refs.length > 0 && inputBatch.trim()) {
    throw new Error("Use only one of selected refs and input batch.");
  }
  if (explicitSelectionDigest && (!selectionLoaded || !selection)) {
    throw new Error("Load the workflow selection declaration before using an explicit selection digest.");
  }
  if (!selectionLoaded || !selection) return input;
  const declaration = selection as unknown as WorkflowSelectionDeclaration;
  return {
    ...input,
    parameters: applyWorkflowSelection(
      parameters,
      declaration,
      refs,
      inputBatch,
      explicitSelectionDigest,
    ),
  };
}

function provenanceText(value: { provenance?: Record<string, unknown> | null }): string {
  return value.provenance ? JSON.stringify(value.provenance) ?? "" : "";
}

function PlaybackCandidateRow({ candidate, executionId }: {
  candidate: PlaybackCandidate;
  executionId?: string;
}) {
  const reviewUrl = playbackReviewUrl(candidate, executionId);

  return (
    <li style={styles.candidate}>
      <pre style={styles.candidateMetadata}>{JSON.stringify(candidate, null, 2)}</pre>
      {reviewUrl ? null : <span style={styles.muted}>Review unavailable</span>}
    </li>
  );
}

function PlaybackCandidates({ candidates = [], executionId }: {
  candidates?: PlaybackCandidate[];
  executionId?: string;
}) {
  if (candidates.length === 0) {
    return <p style={styles.muted}>No playback candidates</p>;
  }
  return (
    <>
      <p>Playback candidates</p>
      <ul style={styles.candidates}>
        {candidates.map((candidate, index) => (
          <PlaybackCandidateRow
            key={`${candidate.key ?? "candidate"}-${index}`}
            candidate={candidate}
            executionId={executionId}
          />
        ))}
      </ul>
    </>
  );
}

/** The review link of each playback candidate that has a location. */
export function PlaybackCandidateLinks({ candidates = [], executionId }: {
  candidates?: PlaybackCandidate[];
  executionId?: string;
}) {
  return (
    <>
      {candidates.map((candidate, index) => {
        const reviewUrl = playbackReviewUrl(candidate, executionId);
        if (!reviewUrl) return null;
        return (
          <Link key={`${candidate.key}-${index}`} to={reviewUrl} className="r4-action">
            {candidate.kind ? `Review playback copy (${candidate.kind})` : "Review playback copy"}
          </Link>
        );
      })}
    </>
  );
}

const EXECUTION_DIAGNOSTICS_TAIL = 50;

type DiagnosticKind = "errors" | "logs";

interface DiagnosticEntry {
  timestamp: string;
  level: string;
  source: string;
  message: string;
}

interface DiagnosticState {
  executionId: string;
  entries: DiagnosticEntry[] | null;
  loading: boolean;
  error: string;
}

const EMPTY_DIAGNOSTIC_STATE: DiagnosticState = {
  executionId: "",
  entries: null,
  loading: false,
  error: "",
};

function parseDiagnosticEntry(value: unknown, kind: DiagnosticKind): DiagnosticEntry {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Malformed workflow ${kind} response: entries must be objects`);
  }
  const entry = value as Record<string, unknown>;
  for (const field of ["timestamp", "level", "source", "message"] as const) {
    if (typeof entry[field] !== "string") {
      throw new Error(`Malformed workflow ${kind} response: entry '${field}' must be a string`);
    }
  }
  return {
    timestamp: entry.timestamp as string,
    level: entry.level as string,
    source: entry.source as string,
    message: entry.message as string,
  };
}

function parseDiagnostic(
  payload: WorkflowErrors | WorkflowLogs,
  kind: DiagnosticKind,
  requestedExecutionId: string,
): Pick<DiagnosticState, "executionId" | "entries"> {
  const key = kind === "errors" ? "error_logs" : "logs";
  const entries = payload[key];
  if (!Array.isArray(entries)) {
    throw new Error(`Malformed workflow ${kind} response: '${key}' must be a list`);
  }
  const execution = payload.execution;
  const executionId = execution && typeof execution === "object" && !Array.isArray(execution)
    ? (execution as Record<string, unknown>).execution_id
    : undefined;
  return {
    executionId: typeof executionId === "string" && executionId
      ? executionId
      : requestedExecutionId,
    entries: entries.map((entry) => parseDiagnosticEntry(entry, kind)),
  };
}

function DiagnosticEntries({ kind, state }: { kind: DiagnosticKind; state: DiagnosticState }) {
  if (state.loading) return <p role="status">Loading {kind} of the run…</p>;
  if (state.error) return <p role="alert" style={styles.error}>Request error: {state.error}</p>;
  if (state.entries === null) return null;
  if (state.entries.length === 0) {
    return <p role="status">No {kind} for run {state.executionId}.</p>;
  }
  return (
    <div style={styles.treeResults}>
      <table style={styles.table}>
        <thead>
          <tr style={styles.headerRow}>
            <th>Run</th><th>Timestamp</th><th>Level</th><th>Source</th><th>Message</th>
          </tr>
        </thead>
        <tbody>
          {state.entries.map((entry, index) => (
            <tr key={`${entry.timestamp}-${entry.source}-${index}`} style={styles.outputRow}>
              <td><code>{state.executionId}</code></td>
              <td className="r4-nowrap"><Time value={entry.timestamp} seconds /></td>
              <td>{entry.level}</td>
              <td>{entry.source}</td>
              <td>{entry.message}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ExecutionDiagnostics({ executionId, errors, logs, onLoad }: {
  executionId: string;
  errors: DiagnosticState;
  logs: DiagnosticState;
  onLoad: () => Promise<void>;
}) {
  const loading = errors.loading || logs.loading;
  return (
    <section aria-labelledby="execution-diagnostics-heading" style={styles.results}>
      <h3 id="execution-diagnostics-heading" tabIndex={-1}>Errors and logs</h3>
      <p style={styles.muted}>
        Run <code>{executionId}</code>: the last {EXECUTION_DIAGNOSTICS_TAIL} entries of each, as
        the server reports them.
      </p>
      <button type="button" onClick={onLoad} disabled={loading} style={styles.button}>
        {loading ? "Loading errors and logs…" : "Load errors and logs"}
      </button>
      <section aria-label="Errors of the run">
        <h4>Errors</h4>
        <DiagnosticEntries kind="errors" state={errors} />
      </section>
      <section aria-label="Logs of the run">
        <h4>Logs</h4>
        <DiagnosticEntries kind="logs" state={logs} />
      </section>
    </section>
  );
}

function diagnosticResult(
  executionId: string,
  kind: DiagnosticKind,
  result: PromiseSettledResult<WorkflowErrors | WorkflowLogs>,
): DiagnosticState {
  if (result.status === "rejected") {
    return { executionId, entries: null, loading: false, error: requestError(result.reason) };
  }
  try {
    return { ...parseDiagnostic(result.value, kind, executionId), loading: false, error: "" };
  } catch (cause) {
    return { executionId, entries: null, loading: false, error: requestError(cause) };
  }
}

export interface ProjectBucketLocation {
  bucket: string;
  prefix: string;
}

/** Use only the manifest location; the final slash includes its parent prefix. */
export function outputFolderLocation(output: ExecutionOutput): ProjectBucketLocation | null {
  if (typeof output.bucket !== "string" || typeof output.key !== "string") return null;
  if (!output.bucket.trim() || !output.key.trim()) return null;
  const slash = output.key.lastIndexOf("/");
  return {
    bucket: output.bucket,
    prefix: slash < 0 ? "" : output.key.slice(0, slash + 1),
  };
}

/** The last segment of a key: what a researcher calls the file. */
export function outputFileName(key: string): string {
  const path = key.endsWith("/") ? key.slice(0, -1) : key;
  return path.slice(path.lastIndexOf("/") + 1) || key;
}

const BYTE_UNITS = ["B", "kB", "MB", "GB", "TB"];

/** 42 -> "42 B", 1536 -> "1.5 kB". Blank when the server gave no size. */
export function formatBytes(size: number | null | undefined): string {
  if (typeof size !== "number" || !Number.isFinite(size) || size < 0) return "";
  let value = size;
  let unit = 0;
  while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const shown = unit === 0 || value >= 100 ? String(Math.round(value)) : value.toFixed(1);
  return `${shown} ${BYTE_UNITS[unit]}`;
}

function StorageFacts({ output }: { output: ExecutionOutput }) {
  return (
    <dl className="r4-facts">
      <div><dt>Bucket</dt><dd>{output.bucket}</dd></div>
      <div><dt>Key</dt><dd style={styles.mono}>{output.key}</dd></div>
      {typeof output.size === "number" ? (
        <div><dt>Size in bytes</dt><dd>{output.size}</dd></div>
      ) : null}
      {output.evidence_keys?.length ? (
        <div><dt>Evidence</dt><dd style={styles.mono}>{output.evidence_keys.join(", ")}</dd></div>
      ) : null}
    </dl>
  );
}

/** Where the file is stored and how it was made: kept, but out of the row. */
function StorageDetails({ output, executionId }: { output: ExecutionOutput; executionId?: string }) {
  const provenance = provenanceText(output);
  return (
    <details className="r4-details">
      <summary>Storage details</summary>
      <StorageFacts output={output} />
      {provenance ? (
        <>
          <p>Provenance</p>
          <pre style={styles.provenance}>{provenance}</pre>
        </>
      ) : null}
      <PlaybackCandidates candidates={output.playback_candidates} executionId={executionId} />
    </details>
  );
}

function OutputActions({ output, executionId, onBrowseFolder }: {
  output: ExecutionOutput;
  executionId?: string;
  onBrowseFolder?: (output: ExecutionOutput) => void;
}) {
  const reviewUrl = playbackReviewUrl(output, executionId);
  const downloadUrl = output.bucket && output.key ? outputDownloadUrl(output) : null;
  return (
    <div className="r4-actions">
      {reviewUrl ? <Link to={reviewUrl} className="r4-action">Review output</Link> : null}
      {downloadUrl ? <a href={downloadUrl} download className="r4-action">Download output</a> : null}
      <PlaybackCandidateLinks candidates={output.playback_candidates} executionId={executionId} />
      {outputFolderLocation(output) ? (
        <button type="button" className="r4-action" onClick={() => onBrowseFolder?.(output)}>
          Browse folder
        </button>
      ) : null}
    </div>
  );
}

export function OutputRow({ output, executionId, onBrowseFolder }: {
  output: ExecutionOutput;
  executionId?: string;
  onBrowseFolder?: (output: ExecutionOutput) => void;
}) {
  const key = typeof output.key === "string" ? output.key : "";
  return (
    <tr style={styles.outputRow}>
      <td className="r4-file">
        <strong title={key}>{outputFileName(key)}</strong>
        <div style={styles.fileKey}>{key}</div>
        <StorageDetails output={output} executionId={executionId} />
      </td>
      <td>{output.step}</td>
      <td className="r4-size" title={typeof output.size === "number" ? `${output.size} bytes` : undefined}>
        {formatBytes(output.size)}
      </td>
      <td>
        <OutputActions output={output} executionId={executionId} onBrowseFolder={onBrowseFolder} />
      </td>
    </tr>
  );
}

export function OutputsPane({ manifest, onBrowseFolder }: {
  manifest: ExecutionOutputsManifest;
  onBrowseFolder?: (output: ExecutionOutput) => void;
}) {
  const executionStatus = manifest.execution_status?.trim() ?? "";
  return (
    <section aria-label="Workflow outputs" style={styles.results}>
      <dl style={styles.metadata}>
        <div><dt>Run id</dt><dd style={styles.mono}>{manifest.execution_id}</dd></div>
        <div><dt>Run status</dt><dd>{executionStatus ? <Status value={executionStatus} /> : "Unavailable"}</dd></div>
        <div><dt>Outputs source</dt><dd>{manifest.outputs_source}</dd></div>
      </dl>
      {manifest.outputs.length === 0 ? (
        <p role="status">No outputs for this run.</p>
      ) : (
        <div className="r4-table-wrap">
          <table className="r4-table">
            <thead>
              <tr><th>File</th><th>Step</th><th>Size</th><th>Actions</th></tr>
            </thead>
            <tbody>
              {manifest.outputs.map((output, index) => (
                <OutputRow
                  key={`${output.step}-${output.key}-${index}`}
                  output={output}
                  executionId={manifest.execution_id}
                  onBrowseFolder={onBrowseFolder}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

interface ExecutionFormProps {
  executionId: string;
  /** Load outputs was pressed with the field empty. */
  missing: boolean;
  loading: boolean;
  onExecutionIdChange: (executionId: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}

function ExecutionForm({
  executionId,
  missing,
  loading,
  onExecutionIdChange,
  onSubmit,
}: ExecutionFormProps) {
  return (
    <form onSubmit={onSubmit} style={styles.form}>
      <label htmlFor={RUN_ID_FIELD_ID}>Run id</label>
      <input
        id={RUN_ID_FIELD_ID}
        name="execution_id"
        value={executionId}
        onChange={(event) => onExecutionIdChange(event.target.value)}
        placeholder="Run id"
        disabled={loading}
        aria-invalid={missing ? true : undefined}
        aria-describedby={missing ? RUN_ID_ERROR_ID : undefined}
        style={styles.input}
      />
      <button type="submit" disabled={loading} style={styles.button}>
        {loading ? "Loading…" : "Load outputs"}
      </button>
      {missing ? (
        <p id={RUN_ID_ERROR_ID} role="alert" style={styles.fieldError}>
          Enter a run id, or pick one under Recent runs.
        </p>
      ) : null}
    </form>
  );
}

interface OutputStateProps {
  manifest: ExecutionOutputsManifest | null;
  loading: boolean;
  error: string;
  onBrowseFolder?: (output: ExecutionOutput) => void;
}

function OutputState({ manifest, loading, error, onBrowseFolder }: OutputStateProps) {
  if (loading) return <p role="status">Loading workflow outputs…</p>;
  if (error) return <p role="alert" style={styles.error}>{error}</p>;
  if (!manifest) {
    return <p style={styles.muted}>Enter a run id to review its outputs.</p>;
  }
  return <OutputsPane manifest={manifest} onBrowseFolder={onBrowseFolder} />;
}

const RECENT_EXECUTIONS_PAGE_LIMIT = 50;

interface RecentExecutionListState {
  executions: RecentExecution[];
  nextCursor: string | null;
  loading: boolean;
  loadingOlder: boolean;
  error: string;
}

type RecentExecutionPageState = Pick<
  RecentExecutionListState,
  "executions" | "nextCursor" | "error"
>;

/** Apply a validated page while leaving the selected execution untouched. */
export function appendRecentExecutionPage(
  current: RecentExecutionPageState,
  page: RecentExecutionPage,
  older: boolean,
): RecentExecutionPageState {
  if (older && page.executions.length === 0) {
    return {
      ...current,
      nextCursor: page.nextCursor,
      error: "Malformed workflow execution list: older page is empty",
    };
  }
  const seen = new Set(current.executions.map((execution) => execution.execution_id));
  const executions = older ? [...current.executions] : page.executions;
  if (older) {
    for (const execution of page.executions) {
      if (seen.has(execution.execution_id)) continue;
      seen.add(execution.execution_id);
      executions.push(execution);
    }
  }
  return { executions, nextCursor: page.nextCursor, error: "" };
}

interface RecentExecutionPickerProps {
  recent: RecentExecutionListState;
  onRefresh: () => void;
  onLoadOlder: () => void;
  onSelect: (executionId: string) => void;
}

function OlderExecutionsControl({ recent, onLoadOlder }: Pick<RecentExecutionPickerProps, "recent" | "onLoadOlder">) {
  if (!recent.nextCursor) return null;
  return (
    <button
      type="button"
      className="r4-action"
      onClick={onLoadOlder}
      disabled={recent.loadingOlder}
      aria-busy={recent.loadingOlder}
    >
      {recent.loadingOlder ? "Loading older runs…" : "Load older"}
    </button>
  );
}

function RecentRunStatus({ status }: { status?: string | null }) {
  if (!status) return <span>Status: Unavailable</span>;
  return <span>Status: <Status value={status} /></span>;
}

/** The job that runs it, as the Jobs page lists it: the same run under its other id. */
function RecentRunJob({ execution }: { execution: RecentExecution }) {
  const jobId = execution.durable_job_id;
  if (typeof jobId !== "string" || !jobId) return null;
  return <span style={styles.muted}>job <span style={styles.mono}>{jobId}</span></span>;
}

function RecentExecutionPicker({ recent, onRefresh, onLoadOlder, onSelect }: RecentExecutionPickerProps) {
  return (
    <section aria-label="Recent runs" style={styles.recentRuns}>
      <div style={styles.recentHeader}>
        <h3>Recent runs</h3>
        <button type="button" className="r4-action" onClick={onRefresh} aria-busy={recent.loading}>
          Refresh recent runs
        </button>
      </div>
      {recent.loading ? <p role="status">Loading recent runs…</p> : null}
      {recent.error ? <p role="alert" style={styles.error}>{recent.error}</p> : null}
      {!recent.loading && !recent.error && recent.executions.length === 0 ? (
        <p role="status">No recent runs.</p>
      ) : null}
      {recent.executions.length > 0 ? (
        <ul style={styles.recentRunList}>
          {recent.executions.map((execution) => (
            <li key={execution.execution_id}>
              <button
                type="button"
                aria-label={`Review recent run ${execution.execution_id}`}
                style={styles.recentRunButton}
                onClick={() => onSelect(execution.execution_id)}
              >
                <span style={styles.mono}>{execution.execution_id}</span>
                <RecentRunStatus status={execution.status} />
                <RecentRunJob execution={execution} />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <OlderExecutionsControl recent={recent} onLoadOlder={onLoadOlder} />
    </section>
  );
}

function normalizeRecentExecutionPage(
  value: RecentExecutionPage | RecentExecution[],
): RecentExecutionPage {
  // The array fallback keeps shallow test doubles and older callers harmless;
  // the real paginated client always returns the validated object shape.
  if (Array.isArray(value)) return { executions: value, nextCursor: null };
  if (
    !value || !Array.isArray(value.executions) ||
    (value.nextCursor !== null &&
      (typeof value.nextCursor !== "string" || value.nextCursor.length === 0))
  ) {
    throw new Error("Malformed workflow execution list: invalid page");
  }
  return value;
}

export interface ProjectTree extends MediaTreeLevel {
  bucket: string;
  prefix: string;
}

interface ProjectTreeResultsProps {
  tree: ProjectTree;
  onOpenPrefix: (prefix: string) => void;
}

function ProjectPrefixList({
  prefixes,
  onOpenPrefix,
}: {
  prefixes: string[];
  onOpenPrefix: (prefix: string) => void;
}) {
  if (prefixes.length === 0) return <p style={styles.muted}>No folders here.</p>;
  return (
    <ul style={styles.prefixList}>
      {prefixes.map((prefix) => (
        <li key={prefix}>
          <button
            type="button"
            aria-label={`Open prefix ${prefix}`}
            onClick={() => onOpenPrefix(prefix)}
            style={styles.prefixButton}
          >
            {prefix}
          </button>
        </li>
      ))}
    </ul>
  );
}

function ProjectObjectTable({ bucket, objects }: { bucket: string; objects: MediaTreeLevel["objects"] }) {
  if (objects.length === 0) return <p style={styles.muted}>No files here.</p>;
  return (
    <table style={styles.table}>
      <thead><tr style={styles.headerRow}><th>Key</th><th>Size (bytes)</th><th>Provenance</th><th>Review</th></tr></thead>
      <tbody>
        {objects.map((object) => {
          const reviewUrl = playbackReviewUrl({ bucket, key: object.key });
          return (
            <tr key={object.key} style={styles.outputRow}>
              <td style={styles.mono}>{object.key}</td>
              <td>{object.size ?? ""}</td>
              <td><pre style={styles.provenance}>{provenanceText(object)}</pre></td>
              <td>{reviewUrl ? <Link to={reviewUrl}>Review</Link> : null}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function ProjectDescendantRow({ entry }: { entry: MediaTreeEntry }) {
  const reviewUrl = entry.is_dir ? null : playbackReviewUrl(entry);
  return (
    <tr style={styles.outputRow}>
      <td style={styles.mono}>{entry.key}</td>
      <td>{entry.is_dir ? "Directory" : "File"}</td>
      <td><pre style={styles.provenance}>{entry.is_dir ? "" : provenanceText(entry)}</pre></td>
      <td>{reviewUrl ? <Link to={reviewUrl}>Review</Link> : ""}</td>
    </tr>
  );
}

function ProjectDescendantResults({ entries }: { entries: MediaTreeEntry[] }) {
  return (
    <div style={styles.treeResults}>
      <h3>Descendants</h3>
      {entries.length === 0 ? <p style={styles.muted}>No descendants found.</p> : (
        <table style={styles.table}>
          <thead><tr style={styles.headerRow}><th>Key</th><th>Type</th><th>Provenance</th><th>Review</th></tr></thead>
          <tbody>
            {entries.map((entry) => (
              <ProjectDescendantRow key={`${entry.bucket}:${entry.key}`} entry={entry} />
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

export function ProjectTreeResults({ tree, onOpenPrefix }: ProjectTreeResultsProps) {
  return (
    <div style={styles.treeResults}>
      <p style={styles.muted}>
        Bucket <code>{tree.bucket}</code> · Prefix <code>{tree.prefix || "(root)"}</code>
      </p>
      <h3>Folders</h3>
      <ProjectPrefixList prefixes={tree.prefixes} onOpenPrefix={onOpenPrefix} />
      <h3>Files</h3>
      <ProjectObjectTable bucket={tree.bucket} objects={tree.objects} />
    </div>
  );
}

interface ProjectBucketContentProps {
  tree: ProjectTree | null;
  loading: boolean;
  error: string;
  onOpenPrefix: (prefix: string) => void;
}

export function ProjectBucketContent({
  tree,
  loading,
  error,
  onOpenPrefix,
}: ProjectBucketContentProps) {
  if (loading) return <p role="status">Loading project bucket…</p>;
  if (error) return <p role="alert" style={styles.error}>{error}</p>;
  if (!tree) return <p style={styles.muted}>Enter a project bucket to browse its media.</p>;
  return <ProjectTreeResults tree={tree} onOpenPrefix={onOpenPrefix} />;
}

function PlayedReviewProvenance({ entry }: { entry: Extract<MediaReviewHistoryEntry, { record: unknown }> }) {
  const { record } = entry;
  return (
    <div>
      <code>{record.key ?? "Unavailable"}</code>
      {record.bucket ? <div style={styles.muted}>{record.bucket}</div> : null}
      <div style={styles.muted}>{record.verification_status}</div>
      {record.etag ? <div style={styles.muted}>ETag {record.etag}</div> : null}
      {record.sha256 ? <div style={styles.muted}>SHA-256 {record.sha256}</div> : null}
    </div>
  );
}

function MediaReviewHistoryRow({ bucket, entry }: {
  bucket: string;
  entry: MediaReviewHistoryEntry;
}) {
  const downloadUrl = mediaReviewDownloadUrl(bucket, entry.key);
  if (entry.record === undefined) {
    return (
      <tr style={styles.outputRow}>
        <td colSpan={6}>
          <code>{entry.key}</code>
          <p role="alert" style={styles.error}>Review record error: {entry.error}</p>
          <a href={downloadUrl} download>Download record</a>
        </td>
      </tr>
    );
  }
  const { record } = entry;
  return (
    <tr style={styles.outputRow}>
      <td className="r4-nowrap"><Time value={record.reviewed_at} /></td>
      <td style={styles.mono}>{record.execution_id ?? "Unavailable"}</td>
      <td>{record.reviewer}</td>
      <td>{record.note}</td>
      <td><PlayedReviewProvenance entry={entry} /></td>
      <td><a href={downloadUrl} download>Download record</a></td>
    </tr>
  );
}

export function MediaReviewHistoryResults({ bucket, entries }: {
  bucket: string;
  entries: MediaReviewHistoryEntry[];
}) {
  if (entries.length === 0) return <p role="status">No saved reviews in this bucket.</p>;
  return (
    <table style={styles.table}>
      <thead>
        <tr style={styles.headerRow}>
          <th>Saved time</th><th>Run</th><th>Reviewer</th><th>Note</th>
          <th>Played media</th><th>Record</th>
        </tr>
      </thead>
      <tbody>
        {entries.map((entry) => (
          <MediaReviewHistoryRow key={entry.key} bucket={bucket} entry={entry} />
        ))}
      </tbody>
    </table>
  );
}

export function MediaReviewHistoryPane({ bucket, executionId = null }: {
  bucket: string;
  executionId?: string | null;
}) {
  const [entries, setEntries] = useState<MediaReviewHistoryEntry[] | null>(null);
  const [loadedBucket, setLoadedBucket] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const requestId = useRef(0);

  async function loadHistory() {
    const selectedBucket = bucket.trim();
    const selectedExecutionId = executionId?.trim() || null;
    const request = ++requestId.current;
    setEntries(null);
    setLoadedBucket(selectedBucket);
    if (!selectedBucket) {
      setLoading(false);
      setError("Enter a project bucket to load review history.");
      return;
    }
    setLoading(true);
    setError("");
    try {
      const result = selectedExecutionId
        ? await listMediaReviewHistory(selectedBucket, { executionId: selectedExecutionId })
        : await listMediaReviewHistory(selectedBucket);
      if (request === requestId.current) setEntries(result);
    } catch (cause) {
      if (request === requestId.current) setError(requestError(cause, "Review history request failed."));
    } finally {
      if (request === requestId.current) setLoading(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void loadHistory();
  }

  return (
    <section aria-labelledby="media-review-history-heading" style={styles.results}>
      <h3 id="media-review-history-heading">Review history</h3>
      <p style={styles.muted}>Read-only saved reviews under <code>reviews/</code>.</p>
      <form aria-label="Load review history" onSubmit={handleSubmit}>
        <button type="submit" disabled={loading} style={styles.button}>
          {loading ? "Loading review history…" : "Load review history"}
        </button>
      </form>
      {error ? <p role="alert" style={styles.error}>Request error: {error}</p> : null}
      {entries ? <MediaReviewHistoryResults bucket={loadedBucket} entries={entries} /> : null}
    </section>
  );
}

export function ProjectBucketPane({ initialLocation = null, executionId = null }: {
  initialLocation?: ProjectBucketLocation | null;
  executionId?: string | null;
} = {}) {
  const location = initialLocation ?? { bucket: selectedProject(), prefix: "" };
  const [bucket, setBucket] = useState(location.bucket);
  const [prefix, setPrefix] = useState(location.prefix);
  const [tree, setTree] = useState<ProjectTree | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const requestId = useRef(0);
  const [descendants, setDescendants] = useState<MediaTreeEntry[] | null>(null);
  const [descendantsLoading, setDescendantsLoading] = useState(false);
  const [descendantsError, setDescendantsError] = useState("");
  const descendantsRequestId = useRef(0);

  function clearDescendants() {
    descendantsRequestId.current += 1;
    setDescendants(null);
    setDescendantsLoading(false);
    setDescendantsError("");
  }

  function clearTree() {
    requestId.current += 1;
    setTree(null);
    setError("");
    setLoading(false);
    clearDescendants();
  }

  useProjectSelectionEffect(() => {
    const handleProjectSelection = (event: Event) => {
      const { projectId } = (event as CustomEvent<ProjectSelectionChangeDetail>).detail;
      setBucket(projectId);
      setPrefix("");
      void loadTree(projectId, "");
    };
    globalThis.addEventListener(PROJECT_SELECTION_CHANGE_EVENT, handleProjectSelection);
    setBucket(location.bucket);
    setPrefix(location.prefix);
    void loadTree(location.bucket, location.prefix);
    return () => {
      requestId.current += 1;
      descendantsRequestId.current += 1;
      globalThis.removeEventListener(PROJECT_SELECTION_CHANGE_EVENT, handleProjectSelection);
    };
  }, [initialLocation]);

  async function loadTree(nextBucket: string, nextPrefix: string) {
    const selectedBucket = nextBucket.trim();
    const currentRequest = ++requestId.current;
    clearDescendants();
    if (!selectedBucket) {
      setTree(null);
      setLoading(false);
      setError("Enter a project bucket.");
      return;
    }
    setTree(null);
    setLoading(true);
    setError("");
    try {
      const level = await listMediaTree(selectedBucket, nextPrefix, { provenance: true });
      if (currentRequest !== requestId.current) return;
      setTree({ bucket: selectedBucket, prefix: nextPrefix, ...level });
    } catch (cause) {
      if (currentRequest !== requestId.current) return;
      setError(failureText("The files could not be listed", cause));
    } finally {
      if (currentRequest === requestId.current) setLoading(false);
    }
  }

  async function loadDescendants() {
    const selectedBucket = bucket.trim();
    if (!selectedBucket) return;
    const request = ++descendantsRequestId.current;
    setDescendants(null);
    setDescendantsLoading(true);
    setDescendantsError("");
    try {
      const entries = await listMediaTreeRecursive(selectedBucket, prefix, { provenance: true });
      if (request !== descendantsRequestId.current) return;
      setDescendants(entries);
    } catch (cause) {
      if (request !== descendantsRequestId.current) return;
      setDescendantsError(failureText("The files below this folder could not be listed", cause));
    } finally {
      if (request === descendantsRequestId.current) setDescendantsLoading(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void loadTree(bucket, prefix);
  }

  function openPrefix(nextPrefix: string) {
    setPrefix(nextPrefix);
    void loadTree(tree?.bucket ?? bucket, nextPrefix);
  }

  return (
    <section aria-labelledby="project-bucket-heading" style={styles.panel}>
      <h2 id={PROJECT_BUCKET_HEADING_ID} tabIndex={-1} style={styles.heading}>Project bucket</h2>
      <p style={styles.description}>Browse the files of the project, one folder at a time.</p>
      <form onSubmit={handleSubmit} style={styles.form}>
        <label htmlFor="project-bucket">Bucket</label>
        <input
          id="project-bucket"
          name="bucket"
          value={bucket}
          onChange={(event) => { setBucket(event.target.value); clearTree(); }}
          placeholder="project bucket"
          disabled={loading}
          style={styles.input}
        />
        <label htmlFor="project-prefix">Prefix</label>
        <input
          id="project-prefix"
          name="prefix"
          value={prefix}
          onChange={(event) => { setPrefix(event.target.value); clearTree(); }}
          placeholder="prefix (optional)"
          disabled={loading}
          style={styles.input}
        />
        <button type="submit" disabled={loading} style={styles.button}>
          {loading ? "Loading…" : "List level"}
        </button>
        <button
          type="button"
          onClick={loadDescendants}
          disabled={!bucket.trim() || descendantsLoading}
          style={styles.button}
        >
          {descendantsLoading ? "Listing everything below…" : "List everything below"}
        </button>
      </form>
      <ProjectBucketContent
        tree={tree}
        loading={loading}
        error={error}
        onOpenPrefix={openPrefix}
      />
      {descendantsError ? <p role="alert" style={styles.error}>{descendantsError}</p> : null}
      {descendants ? <ProjectDescendantResults entries={descendants} /> : null}
      <MediaReviewHistoryPane
        key={`${bucket}:${executionId ?? ""}`}
        bucket={bucket}
        executionId={executionId}
      />
    </section>
  );
}

/** A missing name is said at the name field; every other error is a result. */
function NameRequired({ error }: { error: string }) {
  if (error !== NAME_REQUIRED) return null;
  return <p id={WORKFLOW_NAME_ERROR_ID} role="alert" style={styles.fieldError}>{NAME_REQUIRED}</p>;
}

function nameFieldState(error: string): { "aria-invalid"?: true; "aria-describedby": string } {
  return error === NAME_REQUIRED
    ? { "aria-invalid": true, "aria-describedby": `workflow-name-note ${WORKFLOW_NAME_ERROR_ID}` }
    : { "aria-describedby": "workflow-name-note" };
}

function resultError(error: string): string {
  return error === NAME_REQUIRED ? "" : error;
}

function RunError({ error }: { error: string }) {
  if (!error) return null;
  return <p id={RUN_ERROR_ID} role="alert" tabIndex={-1} style={styles.error}>Request error: {error}</p>;
}

function CommitFeedback({ commitResult, onOpenRun }: {
  commitResult: WorkflowCommitResult | null;
  onOpenRun?: (executionId: string) => void;
}) {
  if (!commitResult) return null;
  const chunked = committedChunks(commitResult);
  const executionId = !chunked && typeof commitResult.execution_id === "string"
    ? commitResult.execution_id
    : null;
  return (
    <CommitSummary result={commitResult} reviewExecutionId={executionId} onOpenRun={onOpenRun}>
      {chunked ? (
        <ChunkedRun key={chunked.execution_id} started={chunked} onOpenRun={onOpenRun} />
      ) : null}
    </CommitSummary>
  );
}

const START_NOTE_ID = "workflow-start-note";

/** The one costly action: disabled, with the reason, until a plan is on screen. */
function startNote(plan: WorkflowPlan | null, typedName: string, started: boolean): string {
  if (!plan) return "Request a plan first.";
  if (started) {
    return "This plan has been started. Request a new plan to start another run.";
  }
  return `Start run: ${planTitle(plan, typedName)}. It starts as planned above, without another question.`;
}

function StartRun({ plan, typedName, disabled, started, committing, onStart }: {
  plan: WorkflowPlan | null;
  typedName: string;
  disabled: boolean;
  /** The commit of this plan has answered: one plan starts one run. */
  started: boolean;
  committing: boolean;
  onStart: () => void;
}) {
  return (
    <div style={styles.startRun}>
      <button
        type="button"
        id="workflow-start"
        onClick={onStart}
        disabled={disabled}
        aria-describedby={START_NOTE_ID}
        style={styles.button}
      >
        {committing ? "Starting run…" : "Start run"}
      </button>
      <p id={START_NOTE_ID} style={styles.startNote}>
        {startNote(plan, typedName, started)}
      </p>
    </div>
  );
}

function RunFeedback({
  plan,
  typedName,
  error,
  commitResult,
  startDisabled,
  committing,
  onStart,
  onOpenRun,
}: {
  plan: WorkflowPlan | null;
  typedName: string;
  error: string;
  commitResult: WorkflowCommitResult | null;
  startDisabled: boolean;
  committing: boolean;
  onStart: () => void;
  onOpenRun?: (executionId: string) => void;
}) {
  return (
    <>
      <div style={styles.results} aria-live="polite">
        <RunError error={error} />
        {plan ? (
          <PlanSummary plan={plan} typedName={typedName}>
            <PlannedChunks plan={plan} />
          </PlanSummary>
        ) : null}
      </div>
      <StartRun
        plan={plan}
        typedName={typedName}
        disabled={startDisabled}
        started={commitResult !== null}
        committing={committing}
        onStart={onStart}
      />
      <CommitFeedback commitResult={commitResult} onOpenRun={onOpenRun} />
    </>
  );
}

const CHUNK_ITEMS_ERROR =
  "Selection error: selection.chunk_items must be a positive integer.";

/** A declared chunk size the server would refuse. Absent is fine: the site has a default. */
function chunkSelectionError(selection: WorkflowSelection | null): string {
  const value = selection?.mode === "chunked" ? selection.chunk_items : undefined;
  if (value === undefined || value === null) return "";
  return Number.isSafeInteger(value) && (value as number) > 0 ? "" : CHUNK_ITEMS_ERROR;
}

function ChunkedRunReview({ selection }: { selection: WorkflowSelection | null }) {
  if (selection?.mode !== "chunked") return null;
  return (
    <p>
      The server splits this selection into several runs, by number of objects and by size.
      The plan shows how many.
    </p>
  );
}

function DeclaredSelection({ selection }: { selection: WorkflowSelection | null }) {
  if (!selection) {
    return <p style={styles.muted}>This workflow takes no input files of its own.</p>;
  }
  return (
    <>
      <p>
        The input files go into the parameter <code>{String(selection.param ?? "")}</code>.
      </p>
      <details className="r4-details">
        <summary>Rules for the input files (JSON)</summary>
        <pre data-testid="workflow-selection" style={styles.plan}>
          {JSON.stringify(selection, null, 2)}
        </pre>
      </details>
    </>
  );
}

function SelectionReview({
  refs,
  selection,
  loaded,
}: {
  refs: string;
  selection: WorkflowSelection | null;
  loaded: boolean;
}) {
  if (!loaded) return null;
  const selected = parseSelectedRefs(refs);
  const selectionError = chunkSelectionError(selection);
  return (
    <div style={styles.results} aria-live="polite">
      <h3>Input files</h3>
      {selectionError ? <p role="alert" style={styles.error}>{selectionError}</p> : null}
      <DeclaredSelection selection={selection} />
      <p>{selected.length} input file{selected.length === 1 ? "" : "s"} chosen</p>
      <ChunkedRunReview selection={selection} />
      {selected.length > 0 ? (
        <ul style={styles.prefixList}>
          {selected.map((ref) => <li key={ref}>{ref}</li>)}
        </ul>
      ) : null}
    </div>
  );
}

/** Which files the run reads: for the few who choose them by address. */
function AdvancedInputFiles({
  selectedRefs,
  inputBatch,
  selectionDigest,
  onSelectedRefs,
  onInputBatch,
  onSelectionDigest,
}: {
  selectedRefs: string;
  inputBatch: string;
  selectionDigest: string;
  onSelectedRefs: (value: string) => void;
  onInputBatch: (value: string) => void;
  onSelectionDigest: (value: string) => void;
}) {
  return (
    <details className="r4-details" data-testid="workflow-advanced">
      <summary>Advanced: choose input files</summary>
      <div style={styles.runForm}>
        <label htmlFor="workflow-selected-refs">Input files (one address per line)</label>
        <p id="workflow-selected-refs-note" style={styles.fieldNote}>
          The stored files this run reads, each as s3://bucket/key. Show inputs first: the
          workflow says which parameter receives them.
        </p>
        <textarea
          id="workflow-selected-refs"
          name="selectedRefs"
          aria-label="Input files (one address per line)"
          aria-describedby="workflow-selected-refs-note"
          value={selectedRefs}
          onChange={(event) => onSelectedRefs(event.target.value)}
          placeholder={"s3://bucket/key\ns3://bucket/other-key"}
          rows={4}
          style={styles.parameters}
        />
        <label htmlFor="workflow-input-batch">Saved input set id (optional)</label>
        <p id="workflow-input-batch-note" style={styles.fieldNote}>
          The id of a set of files pushed earlier from This computer or Sources. Use it
          instead of listing addresses, not together with them.
        </p>
        <input
          id="workflow-input-batch"
          name="inputBatch"
          aria-label="Saved input set id (optional)"
          aria-describedby="workflow-input-batch-note"
          value={inputBatch}
          onChange={(event) => onInputBatch(event.target.value)}
          placeholder="id of a saved input set"
          style={styles.input}
        />
        <label htmlFor="workflow-selection-digest">Selection checksum (optional)</label>
        <p id="workflow-selection-digest-note" style={styles.fieldNote}>
          Only to repeat an earlier run on exactly the same files: the checksum that run
          reported. It needs the input files listed above.
        </p>
        <input
          id="workflow-selection-digest"
          name="selectionDigest"
          aria-label="Selection checksum (optional)"
          aria-describedby="workflow-selection-digest-note"
          value={selectionDigest}
          onChange={(event) => onSelectionDigest(event.target.value)}
          placeholder="sha256: followed by 64 lowercase hex digits"
          style={styles.input}
        />
      </div>
    </details>
  );
}

/** One sentence and a next step; the server's own words stay at the end. */
function packageRequestError(cause: unknown, name: string): string {
  const detail = requestError(cause, "Workflow inputs request failed.");
  if ((cause as { status?: unknown } | null)?.status !== 404) return detail;
  return `No workflow named "${name}" is registered. Pick a name from the list or check the spelling. (${detail})`;
}

function runActionsDisabled(planning: boolean, committing: boolean, selectionLoading: boolean): boolean {
  return planning || committing || selectionLoading;
}

function commitDisabled(
  plan: WorkflowPlan | null,
  planning: boolean,
  committing: boolean,
  started: boolean,
): boolean {
  return !plan || planning || committing || started;
}

export function RunPane({ onOpenRun }: { onOpenRun?: (executionId: string) => void } = {}) {
  const [name, setName] = useState("");
  const [version, setVersion] = useState("");
  const [parameters, setParameters] = useState("{}");
  const [selectedRefs, setSelectedRefs] = useState("");
  const [inputBatch, setInputBatch] = useState("");
  const [selectionDigest, setSelectionDigest] = useState("");
  const [selection, setSelection] = useState<WorkflowSelection | null>(null);
  const [selectionLoaded, setSelectionLoaded] = useState(false);
  const [selectionLoading, setSelectionLoading] = useState(false);
  const [plan, setPlan] = useState<WorkflowPlan | null>(null);
  const [planning, setPlanning] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [error, setError] = useState("");
  const [commitResult, setCommitResult] = useState<WorkflowCommitResult | null>(null);
  const requestId = useRef(0);
  const selectionRequestId = useRef(0);
  const [declared, setDeclared] = useState<WorkflowPackage | null>(null);
  const [catalog, setCatalog] = useState<WorkflowCatalogState>({ status: "loading", entries: [] });
  const [templateError, setTemplateError] = useState("");
  const selectionError = chunkSelectionError(selection);

  const catalogRequestId = useRef(0);

  /** The workflows of the selected project; an answer for an earlier project is dropped. */
  function loadCatalog() {
    const request = ++catalogRequestId.current;
    setCatalog({ status: "loading", entries: [] });
    listWorkflows().then(
      (entries) => { if (catalogRequestId.current === request) setCatalog({ status: "ready", entries }); },
      () => { if (catalogRequestId.current === request) setCatalog({ status: "failed", entries: [] }); },
    );
  }

  useProjectSelectionEffect(() => {
    loadCatalog();
    return () => { catalogRequestId.current += 1; };
  }, []);

  /* Another project: its workflows are asked for, and the plan, the started
     run and the described inputs of the earlier project leave the page. What
     was typed stays. */
  useProjectChanged(() => {
    clearSelection();
    invalidatePlan();
    loadCatalog();
  });

  useProjectSelectionEffect(() => {
    if (commitResult) focusResult(RUN_STARTED_ID);
  }, [commitResult]);

  useProjectSelectionEffect(() => {
    if (plan) focusResult(PLAN_HEADING_ID);
  }, [plan]);

  useProjectSelectionEffect(() => {
    if (resultError(error)) focusResult(RUN_ERROR_ID);
  }, [error]);

  useProjectSelectionEffect(() => {
    if (templateError) revealNote(TEMPLATE_ERROR_ID);
  }, [templateError]);

  function requireName() {
    setError(NAME_REQUIRED);
    focusField(WORKFLOW_NAME_ID);
  }

  function invalidatePlan() {
    requestId.current += 1;
    setPlan(null);
    setPlanning(false);
    setError("");
    setCommitResult(null);
  }

  function changeName(value: string) {
    setName(value);
    clearSelection();
    invalidatePlan();
  }

  function changeVersion(value: string) {
    setVersion(value);
    clearSelection();
    invalidatePlan();
  }

  function changeParameters(value: string) {
    setParameters(value);
    setTemplateError("");
    invalidatePlan();
  }

  function clearSelection() {
    selectionRequestId.current += 1;
    setSelection(null);
    setDeclared(null);
    setSelectionLoaded(false);
    setSelectionLoading(false);
    setTemplateError("");
  }

  function handleFillTemplate() {
    try {
      changeParameters(fillInputTemplate(parameters, workflowInputFields(declared?.parameterSchema)));
    } catch (cause) {
      setTemplateError(requestError(cause, "The template could not be added."));
    }
  }

  function changeSelectedRefs(value: string) {
    setSelectedRefs(value);
    invalidatePlan();
  }

  function changeInputBatch(value: string) {
    setInputBatch(value);
    invalidatePlan();
  }

  function changeSelectionDigest(value: string) {
    setSelectionDigest(value);
    invalidatePlan();
  }

  async function handleLoadSelection() {
    const workflowName = name.trim();
    if (!workflowName) {
      requireName();
      return;
    }
    invalidatePlan();
    clearSelection();
    const request = selectionRequestId.current;
    setSelectionLoading(true);
    try {
      const described = await fetchWorkflowPackage(workflowName, version.trim() || undefined);
      if (selectionRequestId.current !== request) return;
      invalidatePlan();
      setSelection(described.selection);
      setDeclared(described);
      setSelectionLoaded(true);
    } catch (cause) {
      if (selectionRequestId.current === request) {
        setError(packageRequestError(cause, workflowName));
      }
    } finally {
      if (selectionRequestId.current === request) setSelectionLoading(false);
    }
  }

  async function handlePlan(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (selectionLoading) return;
    const currentRequest = requestId.current + 1;
    requestId.current = currentRequest;
    setPlan(null);
    setCommitResult(null);
    setError("");
    if (!name.trim()) {
      requireName();
      return;
    }
    if (selectionError) {
      setError(selectionError);
      return;
    }
    let input: WorkflowInput;
    try {
      input = parseWorkflowParameters(parameters);
    } catch (cause) {
      setError(requestError(cause, "Workflow parameters must be valid JSON."));
      return;
    }
    setPlanning(true);
    try {
      const nextPlan = await planWorkflow(
        name.trim(),
        parametersWithSelection(
          input,
          version,
          selection,
          selectionLoaded,
          selectedRefs,
          inputBatch,
          selectionDigest,
        ),
      );
      if (requestId.current === currentRequest) setPlan(nextPlan);
    } catch (cause) {
      if (requestId.current === currentRequest) {
        setError(requestError(cause, "Workflow plan request failed."));
      }
    } finally {
      if (requestId.current === currentRequest) setPlanning(false);
    }
  }

  async function handleCommit() {
    if (!plan || committing || commitResult) return;
    const currentRequest = requestId.current;
    setCommitting(true);
    setError("");
    setCommitResult(null);
    try {
      const result = await commitWorkflow(name.trim(), plan);
      if (requestId.current === currentRequest) setCommitResult(result);
    } catch (cause) {
      if (requestId.current === currentRequest) {
        setError(requestError(cause, "Workflow commit request failed."));
      }
    } finally {
      setCommitting(false);
    }
  }

  return (
    <section aria-labelledby="workflow-run-heading" style={styles.panel}>
      <h2 id="workflow-run-heading" style={styles.heading}>Run a workflow</h2>
      <p style={styles.description}>
        Name a workflow, request a plan, read it, then start the run. Nothing starts before
        Start run.
      </p>
      <form onSubmit={handlePlan} style={styles.runForm}>
        <label htmlFor="workflow-name">Workflow name</label>
        <input
          id={WORKFLOW_NAME_ID}
          name="workflowName"
          aria-label="Workflow name"
          {...nameFieldState(error)}
          list={WORKFLOW_NAMES_LIST_ID}
          autoComplete="off"
          value={name}
          onChange={(event) => changeName(event.target.value)}
          placeholder="workflow name"
          style={styles.input}
        />
        <WorkflowNameOptions catalog={catalog} />
        <WorkflowCatalogNote catalog={catalog} />
        <NameRequired error={error} />
        <label htmlFor="workflow-version">Workflow version</label>
        <input
          id="workflow-version"
          name="workflowVersion"
          aria-label="Workflow version"
          list={WORKFLOW_VERSIONS_LIST_ID}
          autoComplete="off"
          value={version}
          onChange={(event) => changeVersion(event.target.value)}
          placeholder="version (optional; the newest when empty)"
          style={styles.input}
        />
        <WorkflowVersionOptions catalog={catalog} name={name} />
        <div style={styles.form}>
          <button
            type="button"
            onClick={() => { void handleLoadSelection(); }}
            disabled={runActionsDisabled(planning, committing, selectionLoading)}
            style={styles.button}
          >
            {selectionLoading ? "Loading inputs…" : "Show inputs"}
          </button>
        </div>
        {declared ? (
          <WorkflowInputList
            fields={workflowInputFields(declared.parameterSchema)}
            description={declared.description}
            fillError={templateError}
            onFill={handleFillTemplate}
          />
        ) : null}
        <label htmlFor="workflow-parameters">Input parameters (JSON)</label>
        <textarea
          id="workflow-parameters"
          name="parameters"
          aria-label="Input parameters (JSON)"
          value={parameters}
          onChange={(event) => changeParameters(event.target.value)}
          rows={6}
          style={styles.parameters}
        />
        <AdvancedInputFiles
          selectedRefs={selectedRefs}
          inputBatch={inputBatch}
          selectionDigest={selectionDigest}
          onSelectedRefs={changeSelectedRefs}
          onInputBatch={changeInputBatch}
          onSelectionDigest={changeSelectionDigest}
        />
        <div style={styles.form}>
          <button
            type="submit"
            disabled={runActionsDisabled(planning, committing, selectionLoading) || Boolean(selectionError)}
            style={styles.button}
          >
            {planning ? "Planning…" : "Plan"}
          </button>
        </div>
      </form>
      <SelectionReview refs={selectedRefs} selection={selection} loaded={selectionLoaded} />
      <RunFeedback
        plan={plan}
        typedName={name}
        error={resultError(error)}
        commitResult={commitResult}
        startDisabled={commitDisabled(plan, planning, committing, commitResult !== null)}
        committing={committing}
        onStart={() => { void handleCommit(); }}
        onOpenRun={onOpenRun}
      />
    </section>
  );
}

/** Where the outputs appear; focus lands here once they (or an error) arrive. */
function OutputsHeading({ manifest }: { manifest: ExecutionOutputsManifest | null }) {
  return (
    <>
      <h3 id={OUTPUTS_HEADING_ID} tabIndex={-1} style={styles.resultHeading}>
        {manifest ? `Outputs of run ${manifest.execution_id}` : "Outputs"}
      </h3>
      {manifest ? (
        <p><a href="#execution-diagnostics-heading" className="r4-action">Errors and logs of this run</a></p>
      ) : null}
    </>
  );
}

type MediaTab = "run" | "local" | "sources";
const MEDIA_TABS: readonly TabItem<MediaTab>[] = [
  { id: "run", label: "Run and project bucket" },
  { id: "local", label: "This computer" },
  { id: "sources", label: "Sources" },
];
interface MediaViewState {
  error: string;
  tab: MediaTab;
  /** Load outputs was pressed without a run id: said at the field, not as a result. */
  idMissing: boolean;
}

export function Media() {
  const [executionId, setExecutionId] = useState("");
  const [manifest, setManifest] = useState<ExecutionOutputsManifest | null>(null);
  const [loading, setLoading] = useState(false);
  const [errors, setErrors] = useState<DiagnosticState>(EMPTY_DIAGNOSTIC_STATE);
  const [logs, setLogs] = useState<DiagnosticState>(EMPTY_DIAGNOSTIC_STATE);
  const [recent, setRecent] = useState<RecentExecutionListState>({
    executions: [], nextCursor: null, loading: true, loadingOlder: false, error: "",
  });
  const [view, setView] = useState<MediaViewState>({ error: "", tab: "run", idMissing: false });
  const [bucketLocation, setBucketLocation] = useState<ProjectBucketLocation | null>(null);
  const requestId = useRef(0);
  const recentRequestId = useRef(0);
  const { error, tab, idMissing } = view;

  function clearDiagnostics() {
    setErrors(EMPTY_DIAGNOSTIC_STATE);
    setLogs(EMPTY_DIAGNOSTIC_STATE);
  }

  function setError(message: string) {
    setView((current) => ({ ...current, error: message, idMissing: false }));
  }

  function setTab(nextTab: MediaTab) {
    setView((current) => ({ ...current, tab: nextTab }));
  }

  useProjectSelectionEffect(() => {
    void loadRecentExecutions();
    const linked = runIdFromAddress();
    if (linked) handleRecentSelect(linked);
  }, []);

  /* Another project: its recent runs are asked for, and the opened run of the
     earlier project (its id, outputs, errors and logs) leaves the page. */
  useProjectChanged(() => {
    handleExecutionIdChange("");
    setRecent({ executions: [], nextCursor: null, loading: true, loadingOlder: false, error: "" });
    void loadRecentExecutions();
  });

  useProjectSelectionEffect(() => {
    if (manifest || error) focusResult(OUTPUTS_HEADING_ID);
  }, [manifest, error]);

  useProjectSelectionEffect(() => {
    if (bucketLocation) focusResult(PROJECT_BUCKET_HEADING_ID);
  }, [bucketLocation]);

  async function loadRecentExecutions() {
    const currentRequest = recentRequestId.current + 1;
    recentRequestId.current = currentRequest;
    setRecent((current) => ({ ...current, loading: true, loadingOlder: false, error: "" }));
    try {
      const result = await fetchRecentExecutions({ limit: RECENT_EXECUTIONS_PAGE_LIMIT });
      const page = normalizeRecentExecutionPage(result);
      if (recentRequestId.current === currentRequest) {
        setRecent((current) => ({
          ...current,
          ...appendRecentExecutionPage(current, page, false),
          loading: false,
          loadingOlder: false,
        }));
      }
    } catch (cause) {
      if (recentRequestId.current === currentRequest) {
        setRecent((current) => ({
          ...current,
          loading: false,
          loadingOlder: false,
          error: failureText("The list of runs could not be loaded", cause),
        }));
      }
    }
  }

  async function loadOlderExecutions() {
    const cursor = recent.nextCursor;
    if (!cursor || recent.loading || recent.loadingOlder) return;
    const currentRequest = recentRequestId.current + 1;
    recentRequestId.current = currentRequest;
    setRecent((current) => ({ ...current, loadingOlder: true, error: "" }));
    try {
      const result = await fetchRecentExecutions({
        limit: RECENT_EXECUTIONS_PAGE_LIMIT,
        cursor,
      });
      const page = normalizeRecentExecutionPage(result);
      if (recentRequestId.current !== currentRequest) return;
      setRecent((current) => ({
        ...current,
        ...appendRecentExecutionPage(current, page, true),
        loadingOlder: false,
      }));
    } catch (cause) {
      if (recentRequestId.current === currentRequest) {
        setRecent((current) => ({
          ...current,
          loadingOlder: false,
          error: failureText("The list of runs could not be loaded", cause),
        }));
      }
    }
  }

  function handleExecutionIdChange(value: string) {
    requestId.current += 1;
    setExecutionId(value);
    setManifest(null);
    clearDiagnostics();
    setError("");
    setLoading(false);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const id = executionId.trim();
    if (!id) {
      requestId.current += 1;
      setManifest(null);
      clearDiagnostics();
      setView((current) => ({ ...current, error: "", idMissing: true }));
      setLoading(false);
      focusField(RUN_ID_FIELD_ID);
      return;
    }
    await loadExecutionOutputs(id);
  }

  async function loadExecutionOutputs(id: string) {
    const currentRequest = requestId.current + 1;
    requestId.current = currentRequest;
    setLoading(true);
    setError("");
    setManifest(null);
    clearDiagnostics();
    try {
      const nextManifest = await fetchExecutionOutputs(id);
      if (requestId.current === currentRequest) setManifest(nextManifest);
    } catch (cause) {
      if (requestId.current === currentRequest) {
        setError(failureText("The outputs of this run could not be loaded", cause));
      }
    } finally {
      if (requestId.current === currentRequest) setLoading(false);
    }
  }

  async function loadExecutionDiagnostics() {
    if (!manifest) return;
    const id = manifest.execution_id;
    const currentRequest = requestId.current;
    const loadingState = { executionId: id, entries: null, loading: true, error: "" };
    setErrors(loadingState);
    setLogs(loadingState);
    const [nextErrors, nextLogs] = await Promise.allSettled([
      workflowRuns.fetchWorkflowErrors(id, EXECUTION_DIAGNOSTICS_TAIL),
      workflowRuns.fetchWorkflowLogs(id, EXECUTION_DIAGNOSTICS_TAIL),
    ]);
    if (requestId.current !== currentRequest) return;
    setErrors(diagnosticResult(id, "errors", nextErrors));
    setLogs(diagnosticResult(id, "logs", nextLogs));
  }

  function handleRecentSelect(id: string) {
    setExecutionId(id);
    void loadExecutionOutputs(id);
  }

  function handleBrowseFolder(output: ExecutionOutput) {
    const location = outputFolderLocation(output);
    if (!location) return;
    setBucketLocation(location);
    setTab("run");
  }

  return (
    <Shell title="Workflows and outputs">
      <Tabs
        label="Workflows and outputs sections"
        prefix="media"
        tabs={MEDIA_TABS}
        selected={tab}
        onSelect={setTab}
      />
      <div
        role="tabpanel"
        id="media-run-panel"
        aria-labelledby="media-run-tab"
        hidden={tab !== "run"}
      >
        <RunPane onOpenRun={handleRecentSelect} />
        <ProjectBucketPane
          initialLocation={bucketLocation}
          executionId={manifest?.execution_id ?? null}
        />
        <section aria-labelledby="media-review-heading" style={styles.panel}>
          <h2 id="media-review-heading" style={styles.heading}>Workflow output review</h2>
          <p style={styles.description}>Open the outputs of one run: type its id or pick a recent run.</p>
          <ExecutionForm
            executionId={executionId}
            missing={idMissing}
            loading={loading}
            onExecutionIdChange={handleExecutionIdChange}
            onSubmit={handleSubmit}
          />
          <RecentExecutionPicker
            recent={recent}
            onRefresh={() => { void loadRecentExecutions(); }}
            onLoadOlder={() => { void loadOlderExecutions(); }}
            onSelect={handleRecentSelect}
          />
          <OutputsHeading manifest={loading || error ? null : manifest} />
          <OutputState
            manifest={manifest}
            loading={loading}
            error={error}
            onBrowseFolder={handleBrowseFolder}
          />
          {manifest && !loading && !error ? (
            <ExecutionDiagnostics
              executionId={manifest.execution_id}
              errors={errors}
              logs={logs}
              onLoad={loadExecutionDiagnostics}
            />
          ) : null}
        </section>
      </div>
      <div
        role="tabpanel"
        id="media-local-panel"
        aria-labelledby="media-local-tab"
        hidden={tab !== "local"}
      >
        <LocalInputPanel />
      </div>
      <div
        role="tabpanel"
        id="media-sources-panel"
        aria-labelledby="media-sources-tab"
        hidden={tab !== "sources"}
      >
        <Sources />
      </div>
    </Shell>
  );
}

const styles: Record<string, React.CSSProperties> = {
  panel: { maxWidth: "1400px" },
  heading: { marginTop: 0, marginBottom: "0.5rem", fontSize: "1.1rem" },
  description: { marginTop: 0, color: "#94a3b8" },
  form: { display: "flex", alignItems: "center", gap: "0.625rem", flexWrap: "wrap" },
  runForm: { display: "grid", gap: "0.5rem", maxWidth: "48rem" },
  recentRuns: { marginTop: "1rem" },
  recentHeader: { display: "flex", alignItems: "center", gap: "0.75rem", flexWrap: "wrap" },
  recentRunList: { margin: "0.5rem 0 0", paddingLeft: "1.25rem" },
  recentRunButton: {
    display: "flex", gap: "1rem", flexWrap: "wrap", padding: "0.25rem 0",
    background: "none", border: 0, color: "#e2e8f0", cursor: "pointer", textAlign: "left",
  },
  input: {
    minWidth: "18rem", flex: "1 1 20rem", padding: "0.5rem 0.625rem",
    backgroundColor: "#0f172a", border: "1px solid #475569", borderRadius: "4px", color: "#e2e8f0",
  },
  button: {
    padding: "0.5rem 0.875rem", backgroundColor: "#0369a1", border: "1px solid #38bdf8",
    borderRadius: "4px", color: "#f8fafc", cursor: "pointer",
  },
  results: { marginTop: "1.5rem", overflowX: "auto" },
  metadata: { display: "flex", gap: "2rem", flexWrap: "wrap", margin: "0 0 1rem" },
  table: { width: "100%", borderCollapse: "collapse", fontSize: "0.875rem" },
  headerRow: { textAlign: "left", color: "#94a3b8" },
  outputRow: { borderTop: "1px solid #334155", verticalAlign: "top" },
  mono: { fontFamily: "ui-monospace, monospace", fontSize: "0.8rem", overflowWrap: "anywhere" },
  provenance: { margin: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxWidth: "28rem" },
  candidates: { margin: 0, paddingLeft: "1.25rem" },
  candidate: { marginBottom: "0.5rem", overflowWrap: "anywhere" },
  candidateMetadata: { margin: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere" },
  parameters: {
    width: "100%", boxSizing: "border-box", padding: "0.625rem", resize: "vertical",
    backgroundColor: "#0f172a", border: "1px solid #475569", borderRadius: "4px",
    color: "#e2e8f0", fontFamily: "ui-monospace, monospace",
  },
  plan: {
    margin: 0, padding: "1rem", whiteSpace: "pre-wrap", overflowWrap: "anywhere",
    backgroundColor: "#0f172a", border: "1px solid #334155",
  },
  muted: { color: "#94a3b8" },
  fileKey: {
    color: "#94a3b8", fontFamily: "ui-monospace, monospace", fontSize: "0.75rem",
    overflowWrap: "anywhere",
  },
  fieldNote: { margin: 0, color: "#94a3b8", fontSize: "0.85rem" },
  fieldError: { margin: 0, flexBasis: "100%", color: "#fca5a5" },
  startRun: {
    display: "flex", alignItems: "center", gap: "0.75rem", flexWrap: "wrap", marginTop: "1rem",
  },
  startNote: { margin: 0, color: "#cbd5e1" },
  resultHeading: { marginTop: "1.5rem", marginBottom: "0.5rem" },
  treeResults: { marginTop: "1rem", overflowX: "auto" },
  prefixList: { margin: 0, paddingLeft: "1.25rem" },
  prefixButton: {
    padding: "0.25rem 0", background: "none", border: 0, color: "#38bdf8",
    cursor: "pointer", fontFamily: "ui-monospace, monospace", overflowWrap: "anywhere",
  },
  error: { color: "#fca5a5" },
};
