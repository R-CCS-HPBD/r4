/**
 * Live per-run workflow output review (D-73).
 *
 * The execution outputs manifest is the sole source of rows and playback
 * candidate metadata. Missing optional values stay blank or explicitly
 * unavailable; the view never derives a storage or playback location.
 */

import * as React from "react";
import { useRef, useState, type FormEvent } from "react";
import { Shell } from "../components/Shell";
import { LocalInput } from "./LocalInput";
import {
  fetchExecutionOutputs,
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
  getSelectedProject,
  PROJECT_SELECTION_CHANGE_EVENT,
  type ProjectSelectionChangeDetail,
} from "../companion/project";
import {
  commitWorkflow,
  planWorkflow,
  type WorkflowCommitResult,
  type WorkflowInput,
  type WorkflowPlan,
} from "../companion/workflowRuns";
import {
  fetchWorkflowSelection,
  type WorkflowSelection,
} from "../companion/workflowDefinition";
import {
  applyWorkflowSelection,
  type WorkflowSelectionDeclaration,
} from "../companion/workflowSelection";

/** Direct hook-only test renderers have no mounted component or React dispatcher. */
function useProjectSelectionEffect(effect: () => void | (() => void), deps: []): void {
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

function provenanceText(output: ExecutionOutput): string {
  return output.provenance ? JSON.stringify(output.provenance) ?? "" : "";
}

function PlaybackCandidateRow({ candidate, executionId }: {
  candidate: PlaybackCandidate;
  executionId?: string;
}) {
  const reviewUrl = playbackReviewUrl(candidate, executionId);

  return (
    <li style={styles.candidate}>
      <pre style={styles.candidateMetadata}>{JSON.stringify(candidate, null, 2)}</pre>
      {reviewUrl ? (
        <a href={reviewUrl}>Review</a>
      ) : (
        <span style={styles.muted}>Review unavailable</span>
      )}
    </li>
  );
}

function PlaybackCandidates({ candidates = [], executionId }: {
  candidates?: PlaybackCandidate[];
  executionId?: string;
}) {
  if (candidates.length === 0) {
    return <span style={styles.muted}>No playback candidates</span>;
  }
  return (
    <ul style={styles.candidates}>
      {candidates.map((candidate, index) => (
        <PlaybackCandidateRow
          key={`${candidate.key ?? "candidate"}-${index}`}
          candidate={candidate}
          executionId={executionId}
        />
      ))}
    </ul>
  );
}

export function OutputRow({ output, executionId }: {
  output: ExecutionOutput;
  executionId?: string;
}) {
  const reviewUrl = playbackReviewUrl(output, executionId);

  return (
    <tr style={styles.outputRow}>
      <td>{output.step}</td>
      <td>{output.bucket}</td>
      <td style={styles.mono}>{output.key}</td>
      <td>{output.size ?? ""}</td>
      <td><pre style={styles.provenance}>{provenanceText(output)}</pre></td>
      <td>{output.evidence_keys?.join(", ")}</td>
      <td>
        {reviewUrl ? <div><a href={reviewUrl}>Review output</a></div> : null}
        <PlaybackCandidates candidates={output.playback_candidates} executionId={executionId} />
      </td>
    </tr>
  );
}

export function OutputsPane({ manifest }: { manifest: ExecutionOutputsManifest }) {
  const executionStatus = manifest.execution_status?.trim() || "Unavailable";
  return (
    <section aria-label="Workflow outputs" style={styles.results}>
      <dl style={styles.metadata}>
        <div><dt>Execution ID</dt><dd style={styles.mono}>{manifest.execution_id}</dd></div>
        <div><dt>Execution status</dt><dd>{executionStatus}</dd></div>
        <div><dt>Outputs source</dt><dd>{manifest.outputs_source}</dd></div>
      </dl>
      {manifest.outputs.length === 0 ? (
        <p role="status">No outputs for this execution.</p>
      ) : (
        <table style={styles.table}>
          <thead>
            <tr style={styles.headerRow}>
              <th>Step</th><th>Bucket</th><th>Key</th><th>Size</th>
              <th>Provenance</th><th>Evidence</th><th>Playback candidates</th>
            </tr>
          </thead>
          <tbody>
            {manifest.outputs.map((output, index) => (
              <OutputRow
                key={`${output.step}-${output.key}-${index}`}
                output={output}
                executionId={manifest.execution_id}
              />
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

interface ExecutionFormProps {
  executionId: string;
  loading: boolean;
  onExecutionIdChange: (executionId: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}

function ExecutionForm({
  executionId,
  loading,
  onExecutionIdChange,
  onSubmit,
}: ExecutionFormProps) {
  return (
    <form onSubmit={onSubmit} style={styles.form}>
      <label htmlFor="execution-id">Execution ID</label>
      <input
        id="execution-id"
        name="execution_id"
        value={executionId}
        onChange={(event) => onExecutionIdChange(event.target.value)}
        placeholder="Execution ID"
        disabled={loading}
        style={styles.input}
      />
      <button type="submit" disabled={loading} style={styles.button}>
        {loading ? "Loading…" : "Load outputs"}
      </button>
    </form>
  );
}

interface OutputStateProps {
  manifest: ExecutionOutputsManifest | null;
  loading: boolean;
  error: string;
}

function OutputState({ manifest, loading, error }: OutputStateProps) {
  if (loading) return <p role="status">Loading workflow outputs…</p>;
  if (error) return <p role="alert">Request error: {error}</p>;
  if (!manifest) {
    return <p style={styles.muted}>Enter an execution ID to review its outputs.</p>;
  }
  return <OutputsPane manifest={manifest} />;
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
  if (prefixes.length === 0) return <p style={styles.muted}>No child prefixes at this level.</p>;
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
  if (objects.length === 0) return <p style={styles.muted}>No objects at this level.</p>;
  return (
    <table style={styles.table}>
      <thead><tr style={styles.headerRow}><th>Key</th><th>Size (bytes)</th><th>Review</th></tr></thead>
      <tbody>
        {objects.map((object) => {
          const reviewUrl = playbackReviewUrl({ bucket, key: object.key });
          return (
            <tr key={object.key} style={styles.outputRow}>
              <td style={styles.mono}>{object.key}</td>
              <td>{object.size ?? ""}</td>
              <td>{reviewUrl ? <a href={reviewUrl}>Review</a> : null}</td>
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
      <td>{reviewUrl ? <a href={reviewUrl}>Review</a> : ""}</td>
    </tr>
  );
}

function ProjectDescendantResults({ entries }: { entries: MediaTreeEntry[] }) {
  return (
    <div style={styles.treeResults}>
      <h3>Descendants</h3>
      {entries.length === 0 ? <p style={styles.muted}>No descendants found.</p> : (
        <table style={styles.table}>
          <thead><tr style={styles.headerRow}><th>Key</th><th>Type</th><th>Review</th></tr></thead>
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
      <h3>Child prefixes</h3>
      <ProjectPrefixList prefixes={tree.prefixes} onOpenPrefix={onOpenPrefix} />
      <h3>Objects</h3>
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
  if (error) return <p role="alert" style={styles.error}>Request error: {error}</p>;
  if (!tree) return <p style={styles.muted}>Enter a project bucket to browse its media.</p>;
  return <ProjectTreeResults tree={tree} onOpenPrefix={onOpenPrefix} />;
}

export function ProjectBucketPane() {
  const [bucket, setBucket] = useState(selectedProject());
  const [prefix, setPrefix] = useState("");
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
    void loadTree(selectedProject(), "");
    return () => {
      requestId.current += 1;
      descendantsRequestId.current += 1;
      globalThis.removeEventListener(PROJECT_SELECTION_CHANGE_EVENT, handleProjectSelection);
    };
  }, []);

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
      const level = await listMediaTree(selectedBucket, nextPrefix);
      if (currentRequest !== requestId.current) return;
      setTree({ bucket: selectedBucket, prefix: nextPrefix, ...level });
    } catch (cause) {
      if (currentRequest !== requestId.current) return;
      setError(requestError(cause, "Project bucket request failed."));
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
      const entries = await listMediaTreeRecursive(selectedBucket, prefix);
      if (request !== descendantsRequestId.current) return;
      setDescendants(entries);
    } catch (cause) {
      if (request !== descendantsRequestId.current) return;
      setDescendantsError(requestError(cause, "Recursive project bucket request failed."));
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
      <h2 id="project-bucket-heading" style={styles.heading}>Project bucket</h2>
      <p style={styles.description}>Browse one level of raw project-bucket keys.</p>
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
          {descendantsLoading ? "Loading descendants…" : "Load descendants"}
        </button>
      </form>
      <ProjectBucketContent
        tree={tree}
        loading={loading}
        error={error}
        onOpenPrefix={openPrefix}
      />
      {descendantsError ? <p role="alert" style={styles.error}>Request error: {descendantsError}</p> : null}
      {descendants ? <ProjectDescendantResults entries={descendants} /> : null}
    </section>
  );
}

function RunFeedback({
  plan,
  error,
  commitResult,
}: {
  plan: WorkflowPlan | null;
  error: string;
  commitResult: WorkflowCommitResult | null;
}) {
  return (
    <div style={styles.results} aria-live="polite">
      {error ? <p role="alert" style={styles.error}>Request error: {error}</p> : null}
      {plan ? (
        <>
          <h3>Review plan</h3>
          <pre data-testid="workflow-plan" style={styles.plan}>{JSON.stringify(plan, null, 2)}</pre>
        </>
      ) : null}
      {commitResult ? (
        <>
          <h3>Commit result</h3>
          <pre data-testid="workflow-commit-result" style={styles.plan}>
            {JSON.stringify(commitResult, null, 2)}
          </pre>
        </>
      ) : null}
    </div>
  );
}

const CHUNK_ITEMS_ERROR =
  "Selection error: selection.chunk_items must be a positive integer when selection.mode is 'chunked'.";

function declaredChunkItems(selection: WorkflowSelection | null): number | null {
  if (selection?.mode !== "chunked") return null;
  const value = selection.chunk_items;
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}

function chunkSelectionError(selection: WorkflowSelection | null): string {
  return selection?.mode === "chunked" && declaredChunkItems(selection) === null
    ? CHUNK_ITEMS_ERROR
    : "";
}

function ChunkedRunReview({ chunkItems, selectedCount }: {
  chunkItems: number | null;
  selectedCount: number;
}) {
  if (chunkItems === null) return null;
  const chunkRuns = Math.ceil(selectedCount / chunkItems);
  const finalChunkSize = selectedCount - Math.max(0, chunkRuns - 1) * chunkItems;
  return (
    <>
      <p>Chunked runs: {chunkRuns} {chunkRuns === 1 ? "run" : "runs"}</p>
      <p>Final chunk size: {finalChunkSize}</p>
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
  const chunkItems = declaredChunkItems(selection);
  const selectionError = chunkSelectionError(selection);
  return (
    <div style={styles.results} aria-live="polite">
      <h3>Selection review</h3>
      {selectionError ? <p role="alert" style={styles.error}>{selectionError}</p> : null}
      {selection ? (
        <>
          <p>Target parameter: <code>{String(selection.param ?? "")}</code></p>
          <pre data-testid="workflow-selection" style={styles.plan}>
            {JSON.stringify(selection, null, 2)}
          </pre>
        </>
      ) : (
        <p style={styles.muted}>This workflow has no selection declaration.</p>
      )}
      <p>{selected.length} selected ref{selected.length === 1 ? "" : "s"}</p>
      <ChunkedRunReview chunkItems={chunkItems} selectedCount={selected.length} />
      {selected.length > 0 ? (
        <ul style={styles.prefixList}>
          {selected.map((ref) => <li key={ref}>{ref}</li>)}
        </ul>
      ) : null}
    </div>
  );
}

function runActionsDisabled(planning: boolean, committing: boolean, selectionLoading: boolean): boolean {
  return planning || committing || selectionLoading;
}

function commitDisabled(
  plan: WorkflowPlan | null,
  planning: boolean,
  committing: boolean,
): boolean {
  return !plan || planning || committing;
}

export function RunPane() {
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
  const selectionError = chunkSelectionError(selection);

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
    invalidatePlan();
  }

  function clearSelection() {
    selectionRequestId.current += 1;
    setSelection(null);
    setSelectionLoaded(false);
    setSelectionLoading(false);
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
      setError("Enter a workflow name.");
      return;
    }
    invalidatePlan();
    clearSelection();
    const request = selectionRequestId.current;
    setSelectionLoading(true);
    try {
      const declaration = await fetchWorkflowSelection(workflowName, version.trim() || undefined);
      if (selectionRequestId.current !== request) return;
      invalidatePlan();
      setSelection(declaration);
      setSelectionLoaded(true);
    } catch (cause) {
      if (selectionRequestId.current === request) {
        setError(requestError(cause, "Workflow selection declaration request failed."));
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
      setError("Enter a workflow name.");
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
    if (!plan || committing) return;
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
      <h2 id="workflow-run-heading" style={styles.heading}>Run</h2>
      <p style={styles.description}>Request a workflow plan, review it, then explicitly commit it.</p>
      <form onSubmit={handlePlan} style={styles.runForm}>
        <label htmlFor="workflow-name">Workflow name</label>
        <input
          id="workflow-name"
          name="workflowName"
          aria-label="Workflow name"
          value={name}
          onChange={(event) => changeName(event.target.value)}
          placeholder="workflow name"
          style={styles.input}
        />
        <label htmlFor="workflow-version">Workflow version</label>
        <input
          id="workflow-version"
          name="workflowVersion"
          aria-label="Workflow version"
          value={version}
          onChange={(event) => changeVersion(event.target.value)}
          placeholder="version (optional)"
          style={styles.input}
        />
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
        <label htmlFor="workflow-selected-refs">Selected refs (one per line)</label>
        <textarea
          id="workflow-selected-refs"
          name="selectedRefs"
          aria-label="Selected refs (one per line)"
          value={selectedRefs}
          onChange={(event) => changeSelectedRefs(event.target.value)}
          placeholder={"s3://bucket/key\ns3://bucket/other-key"}
          rows={4}
          style={styles.parameters}
        />
        <label htmlFor="workflow-input-batch">Durable input batch id (optional)</label>
        <input
          id="workflow-input-batch"
          name="inputBatch"
          aria-label="Durable input batch id (optional)"
          value={inputBatch}
          onChange={(event) => changeInputBatch(event.target.value)}
          placeholder="Existing batch id; cannot be combined with selected refs"
          style={styles.input}
        />
        <label htmlFor="workflow-selection-digest">Frozen selection digest (optional)</label>
        <input
          id="workflow-selection-digest"
          name="selectionDigest"
          aria-label="Frozen selection digest (optional)"
          value={selectionDigest}
          onChange={(event) => changeSelectionDigest(event.target.value)}
          placeholder="sha256:<64 lowercase hex>; requires selected refs"
          style={styles.input}
        />
        <div style={styles.form}>
          <button
            type="submit"
            disabled={runActionsDisabled(planning, committing, selectionLoading) || Boolean(selectionError)}
            style={styles.button}
          >
            {planning ? "Planning…" : "Plan"}
          </button>
          <button
            type="button"
            onClick={() => { void handleCommit(); }}
            disabled={commitDisabled(plan, planning, committing)}
            style={styles.button}
          >
            {committing ? "Committing…" : "Commit"}
          </button>
          <button
            type="button"
            onClick={() => { void handleLoadSelection(); }}
            disabled={runActionsDisabled(planning, committing, selectionLoading)}
            style={styles.button}
          >
            {selectionLoading ? "Loading declaration…" : "Load declaration"}
          </button>
        </div>
      </form>
      <SelectionReview refs={selectedRefs} selection={selection} loaded={selectionLoaded} />
      <RunFeedback plan={plan} error={error} commitResult={commitResult} />
    </section>
  );
}

type MediaTab = "run" | "local";
interface MediaViewState {
  error: string;
  tab: MediaTab;
}

export function Media() {
  const [executionId, setExecutionId] = useState("");
  const [manifest, setManifest] = useState<ExecutionOutputsManifest | null>(null);
  const [loading, setLoading] = useState(false);
  const [view, setView] = useState<MediaViewState>({ error: "", tab: "run" });
  const requestId = useRef(0);
  const { error, tab } = view;

  function setError(message: string) {
    setView((current) => ({ ...current, error: message }));
  }

  function setTab(nextTab: MediaTab) {
    setView((current) => ({ ...current, tab: nextTab }));
  }

  function handleExecutionIdChange(value: string) {
    requestId.current += 1;
    setExecutionId(value);
    setManifest(null);
    setError("");
    setLoading(false);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const currentRequest = requestId.current + 1;
    requestId.current = currentRequest;
    const id = executionId.trim();
    if (!id) {
      setManifest(null);
      setError("Enter an execution ID.");
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    setManifest(null);
    try {
      const nextManifest = await fetchExecutionOutputs(id);
      if (requestId.current === currentRequest) setManifest(nextManifest);
    } catch (cause) {
      if (requestId.current === currentRequest) setError(requestError(cause));
    } finally {
      if (requestId.current === currentRequest) setLoading(false);
    }
  }

  return (
    <Shell title="Media">
      <div role="tablist" aria-label="Media sources" style={styles.tabs}>
        <button
          type="button"
          role="tab"
          id="media-run-tab"
          aria-selected={tab === "run"}
          aria-controls="media-run-panel"
          onClick={() => setTab("run")}
          style={styles.tab}
        >
          Run and project bucket
        </button>
        <button
          type="button"
          role="tab"
          id="media-local-tab"
          aria-selected={tab === "local"}
          aria-controls="media-local-panel"
          onClick={() => setTab("local")}
          style={styles.tab}
        >
          This computer
        </button>
      </div>
      <div
        role="tabpanel"
        id="media-run-panel"
        aria-labelledby="media-run-tab"
        hidden={tab !== "run"}
      >
        <RunPane />
        <ProjectBucketPane />
        <section aria-labelledby="media-review-heading" style={styles.panel}>
          <h2 id="media-review-heading" style={styles.heading}>Workflow output review</h2>
          <p style={styles.description}>Load the server-built outputs manifest for one execution.</p>
          <ExecutionForm
            executionId={executionId}
            loading={loading}
            onExecutionIdChange={handleExecutionIdChange}
            onSubmit={handleSubmit}
          />
          <OutputState manifest={manifest} loading={loading} error={error} />
        </section>
      </div>
      <div
        role="tabpanel"
        id="media-local-panel"
        aria-labelledby="media-local-tab"
        hidden={tab !== "local"}
      >
        <LocalInput />
      </div>
    </Shell>
  );
}

const styles: Record<string, React.CSSProperties> = {
  panel: { maxWidth: "1400px" },
  tabs: { display: "flex", gap: "0.5rem", marginBottom: "1.5rem" },
  tab: {
    padding: "0.5rem 0.875rem", backgroundColor: "#1e293b", border: "1px solid #475569",
    borderRadius: "4px", color: "#e2e8f0", cursor: "pointer",
  },
  heading: { marginTop: 0, marginBottom: "0.5rem", fontSize: "1.1rem" },
  description: { marginTop: 0, color: "#94a3b8" },
  form: { display: "flex", alignItems: "center", gap: "0.625rem", flexWrap: "wrap" },
  runForm: { display: "grid", gap: "0.5rem", maxWidth: "48rem" },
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
  treeResults: { marginTop: "1rem", overflowX: "auto" },
  prefixList: { margin: 0, paddingLeft: "1.25rem" },
  prefixButton: {
    padding: "0.25rem 0", background: "none", border: 0, color: "#38bdf8",
    cursor: "pointer", fontFamily: "ui-monospace, monospace", overflowWrap: "anywhere",
  },
  error: { color: "#fca5a5" },
};
