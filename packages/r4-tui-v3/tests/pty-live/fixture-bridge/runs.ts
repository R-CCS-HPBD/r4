/**
 * Runs of the fixture as the next shell's run viewer reads them (lane runs,
 * 2026-12-24; audit WJ-01 to WJ-04, WJ-09): the traces, the log and the
 * result manifest of the canned run `fxwf-run-0001`, a run that waits at a
 * manual gate (`fxwf-run-0002`) and one that failed (`fxwf-run-0003`).
 *
 * The reads by id (`traces.execution`, `workflow.logs`, `workflow.results`)
 * and the two writes (`workflow.approve_gate`, `workflow.cancel`) are always
 * mounted: before this module the fixture answered them `unknown method`,
 * and no journey read them. What changes an answer older journeys do read
 * is opt-in with `R4_PTY_FIXTURE_RUNS=1`: the richer record of
 * `fxwf-run-0001` (version, user, project, digest, its own step total, a
 * durable job) and the two further runs in `workflow.detail`.
 *
 * Shapes: `bridge_server.py` `workflow_logs` (`{ lines: [{ kind, text }],
 * empty, notice }`), `workflow_results` with `native: true` (UMRS's
 * `ResultManifest`, plus `downloaded_files` when a `destination` is given),
 * `traces_execution` (`{ traces: TraceRow[], count }`), `WorkflowStatusAck`.
 */

type Json = Record<string, unknown>;

export const RUNS = process.env.R4_PTY_FIXTURE_RUNS === "1";

export const FX_RUN = "fxwf-run-0001";
export const FX_GATE_RUN = "fxwf-run-0002";
export const FX_FAILED_RUN = "fxwf-run-0003";
const FX_WORKFLOW = "fx-pipeline";
const FX_VERSION = "1.2.0";
const FX_DIGEST = "3f9a1c0de4b7a6f2c8d1e09b5a4c3d2e1f0a9b8c7d6e5f4a3b2c1d0e9f8a7b6c";
/** The runs started eight minutes before the fixture did, so a frame shows
 * a run of minutes (the canned record of server.ts keeps its fixed 2025 time). */
const STARTED_AT = Math.floor(Date.now() / 1000) - 480;

/** What the two writes changed: a gate answered, a stop asked for. */
const changed = { gate: "" as "" | "approved" | "rejected", stopping: new Set<string>() };

/** Epoch seconds, as UMRS's `StepProgress` carries its times. */
const at = (offsetSeconds: number): number => STARTED_AT + offsetSeconds;

function knownRun(params: Json): string {
  const id = String(params.execution_id ?? "");
  if (id !== FX_RUN && id !== FX_GATE_RUN && id !== FX_FAILED_RUN) throw new Error(`workflow.not_found: execution ${id} not found`);
  return id;
}

// ── the records ─────────────────────────────────────────────────────────────

const done = (name: string, from: number, to: number): Json => ({ name, status: "succeeded", started_at: at(from), finished_at: at(to) });

const IDENTITY = {
  workflow_name: FX_WORKFLOW,
  workflow_version: FX_VERSION,
  source_sha256: FX_DIGEST,
  user_id: "fx-user",
  submitted_at: STARTED_AT - 4,
  started_at: STARTED_AT,
  params: { project_id: "fx", station: "FX01" },
  steps_total: 5,
};

/** The running run, with what a real record carries beyond its steps. */
export function richerRun(): Json {
  return {
    ...IDENTITY,
    execution_id: FX_RUN,
    status: "running",
    progress: 0.4,
    steps_done: 2,
    durable_job_id: "fx-job-1",
    cancel_requested: changed.stopping.has(FX_RUN),
    steps: [done("fetch", 0, 42), done("prep", 42, 131), { name: "train", status: "running", started_at: at(131) }],
  };
}

/** `train` waits at a manual gate until `workflow.approve_gate` answers it. */
function gateRun(): Json {
  const train = changed.gate === "" ? { name: "train", status: "waiting_approval", started_at: at(131) } : { name: "train", status: changed.gate === "approved" ? "running" : "failed", started_at: at(131), ...(changed.gate === "rejected" ? { error: "gate rejected by fx-user" } : {}) };
  const rejected = changed.gate === "rejected";
  return {
    ...IDENTITY,
    execution_id: FX_GATE_RUN,
    status: rejected ? "failed" : changed.gate === "approved" ? "running" : "waiting_approval",
    ...(rejected ? { error: "gate rejected by fx-user at train", finished_at: STARTED_AT + 300 } : {}),
    steps_done: 2,
    cancel_requested: changed.stopping.has(FX_GATE_RUN),
    steps: [done("fetch", 0, 42), done("prep", 42, 131), train],
  };
}

const TRAIN_ERROR = "CUDA out of memory: tried to allocate 2.4 GiB on fx-node-01 (batch 48 of 200)\nTraceback (most recent call last): fx_train.py line 212";

function failedRun(): Json {
  return {
    ...IDENTITY,
    execution_id: FX_FAILED_RUN,
    status: "failed",
    error: "step train failed: CUDA out of memory",
    finished_at: STARTED_AT + 406,
    steps_done: 2,
    steps: [done("fetch", 0, 42), done("prep", 42, 131), { name: "train", status: "failed", started_at: at(131), finished_at: at(406), error: TRAIN_ERROR }],
  };
}

/** `workflow.detail` of the runs this module owns, with `R4_PTY_FIXTURE_RUNS=1`;
 * null otherwise, and for any other id (the server's own answer stands). */
export function runsDetail(params: Json): { execution: Json } | null {
  if (!RUNS) return null;
  const id = String(params.execution_id ?? "");
  if (id === FX_RUN) return { execution: richerRun() };
  if (id === FX_GATE_RUN) return { execution: gateRun() };
  if (id === FX_FORM_RUN) return { execution: formRun() };
  return id === FX_FAILED_RUN ? { execution: failedRun() } : null;
}

/** The id the pages fixture's `workflow.run` answers with (`pages.ts`): the
 * run form opens that run's viewer after a start (audit WJ-18), so the run
 * is known here, as one just submitted: no step has started. */
export const FX_FORM_RUN = "wf-fixture-01";

function formRun(): Json {
  return { execution_id: FX_FORM_RUN, workflow_name: "fit-residuals", workflow_version: "1.2.0", status: "queued", user_id: "fx-user", started_at: Date.now() / 1000 - 2, steps: [] };
}

/** The rows of `workflow.executions.list` for the three runs, with
 * `R4_PTY_FIXTURE_RUNS=1` (work.ts lists them beside its own run: a run the
 * list does not name is shown as no longer known to the server). */
export function runsListRows(): Json[] {
  if (!RUNS) return [];
  return [richerRun(), gateRun(), failedRun()].map(({ steps: _steps, params: _params, ...row }) => row);
}

// ── traces ──────────────────────────────────────────────────────────────────

function trace(execution: string, step: string, status: string, extra: Json = {}): Json {
  return { trace_id: `tr-${execution.slice(-4)}-${step}`, execution_id: execution, step_name: step, step_type: "tool", status, job_id: "fx-job-1", attempt_id: "fx-att-1", ...extra };
}

function tracesOf(execution: string): Json[] {
  const head = [
    trace(execution, "fetch", "succeeded", { duration_ms: 42_000, tool_calls: [{}, {}], artifact_refs: [{}] }),
    trace(execution, "prep", "succeeded", { duration_ms: 89_000, tool_calls: [{}], retrieval_refs: [{}, {}] }),
  ];
  if (execution === FX_FAILED_RUN) return [...head, trace(execution, "train", "failed", { step_type: "llm", duration_ms: 275_000, model_ref: { model: "fx-model" }, error: TRAIN_ERROR })];
  return [...head, trace(execution, "train", "running", { step_type: "llm", progress: 0.35, model_ref: { model: "fx-model" } })];
}

function tracesExecution(params: Json): Json {
  const traces = tracesOf(knownRun(params));
  return { traces, count: traces.length };
}

// ── the log ─────────────────────────────────────────────────────────────────

/** A line longer than any terminal, so the viewer's wrapping is seen. */
const LONG_LINE = `train: epoch 3 of 10, loss 0.4127, lr 0.00030, ${Array.from({ length: 12 }, (_, i) => `station FX${String(i + 1).padStart(2, "0")} residual 0.0${i + 1}`).join(", ")}`;

const LOG: Readonly<Record<string, readonly string[]>> = {
  fetch: ["fetch: 12 waveform files listed", "fetch: 12 of 12 files copied (48 MB)"],
  prep: ["prep: band-pass 1 to 20 Hz", "prep: 3 traces dropped (gaps)", "prep: 9 traces written"],
  train: ["train: 9 traces, 2 workers", "train: epoch 1 of 10, loss 0.9130", "train: epoch 2 of 10, loss 0.6012", LONG_LINE],
};

function workflowLogs(params: Json): Json {
  const run = knownRun(params);
  const step = typeof params.step === "string" && params.step !== "" ? params.step : undefined;
  const names = step === undefined ? Object.keys(LOG) : [step];
  const lines = names.flatMap((name) => (LOG[name] ?? []).map((text) => ({ kind: "log", text })));
  const tail = run === FX_FAILED_RUN && (step === undefined || step === "train") ? TRAIN_ERROR.split("\n").map((text) => ({ kind: "error", text })) : [];
  const all = [...lines, ...tail];
  return all.length === 0 ? { lines: [], empty: true, notice: `no log lines for step ${step ?? ""} of ${run}` } : { lines: all, empty: false, notice: "" };
}

// ── results ─────────────────────────────────────────────────────────────────

const OUTPUTS = [
  { bucket: "fx-results", key: "prep/traces.parquet", step: "prep", role: "intermediate", storage: "s3", media_type: "application/vnd.apache.parquet", size_bytes: 1_843_200, checksum: "sha256:9b1d5a7c3e2f4a6b8c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b", verification_state: "verified", version_id: "v3", etag: "e-01" },
  { bucket: "fx-results", key: "train/model.ckpt", step: "train", role: "model", storage: "s3", media_type: "application/octet-stream", size_bytes: 268_435_456, checksum: "sha256:0a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f9", verification_state: "verified", version_id: "v1", etag: "e-02" },
  { bucket: "fx-results", key: "report/summary.md", step: "report", role: "report", storage: "s3", media_type: "text/markdown", size_bytes: 2_310, checksum: "sha256:77aa55cc33ee11ff0099887766554433221100ffeeddccbbaa99887766554433", verification_state: "unverified", version_id: "v1", etag: "e-03" },
];

function workflowResults(params: Json): Json {
  const run = knownRun(params);
  const partial = run !== FX_FAILED_RUN;
  const outputs = run === FX_FAILED_RUN ? OUTPUTS.slice(0, 1) : OUTPUTS;
  const manifest = {
    schema_version: "1",
    execution_id: run,
    project_id: "fx",
    job_id: "fx-job-1",
    attempt_id: "fx-att-1",
    attempt_no: 1,
    partial,
    outputs,
    outputs_total: outputs.length,
    verification: "partial",
    checksums: Object.fromEntries(outputs.map((one) => [one.key, one.checksum])),
    models: [],
    inputs: [],
  };
  const destination = typeof params.destination === "string" && params.destination !== "" ? params.destination : undefined;
  // The real bridge writes the files and names them; the fixture names them
  // under the destination and writes nothing.
  return destination === undefined ? manifest : { ...manifest, downloaded_files: outputs.map((one) => `${destination}/${one.key}`) };
}

// ── the two writes ──────────────────────────────────────────────────────────

function approveGate(params: Json): Json {
  const run = knownRun(params);
  const step = String(params.step_name ?? "");
  if (run !== FX_GATE_RUN || step !== "train" || changed.gate !== "") throw new Error(`workflow.gate_not_waiting: step ${step} of ${run} does not wait for approval`);
  // The bridge reads `approved` with bool(): only a real boolean is right.
  if (typeof params.approved !== "boolean") throw new Error("workflow.bad_request: approved must be a boolean");
  changed.gate = params.approved ? "approved" : "rejected";
  return { execution_id: run, status: params.approved ? "running" : "failed" };
}

function workflowCancel(params: Json): Json {
  const run = knownRun(params);
  changed.stopping.add(run);
  return { execution_id: run, status: "cancel_requested" };
}

/** The handlers this module adds to the bridge's method table. */
export const RUN_HANDLERS: Record<string, (params: Json) => unknown> = {
  "traces.execution": tracesExecution,
  "workflow.logs": workflowLogs,
  "workflow.results": workflowResults,
  "workflow.approve_gate": approveGate,
  "workflow.cancel": workflowCancel,
};
