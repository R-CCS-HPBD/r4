/**
 * Workflow-execution mission overlay (TUI/rccs sweep batch, 2026-09-27).
 *
 * Enter on a workflow-execution row: one card joining what the HPC run is
 * RIGHT NOW — workflow identity, status, a live status DAG (2026-10-20:
 * definition depends_on topology + glyph-per-node status from the polled
 * execution record, with a bucket-count summary header; linear fallback
 * honestly labeled), per-step rows (status, wall time, measured GPU cost
 * when the step executor stamped it), and a cost footer summing only
 * measured steps (unmeasured steps counted, never approximated — ADR-067's
 * own rule). Re-renders reactively off the store's live poll; `T` opens
 * execution traces, `x` cancels, Esc closes.
 */

import { For, Show, createMemo } from "solid-js";
import { useTerminalDims } from "../lib/terminal-dims";
import { palette, statusIcon } from "../themes";
import { workspace, actions } from "../stores";
import { umrsWorkflowStore, umrsWorkflowActions } from "../stores/umrs-workflow";
import { clipOneLine } from "../lib/team-live";
import { progressSuffix } from "../lib/workflow-activity";
import { buildExecDag } from "../lib/workflow-exec-graph";
import { statusForStep } from "../lib/workflow-graph-projection";
import { runDefinitionKey, runLabelWithDigest, type VersionedRun } from "../lib/workflow-versions";
import { endpointLine, stepBadge, type ServingView } from "../lib/workflow-serving";
import { fitCells, servingAscii, servingHeader, servingNotice, shownServing } from "../lib/workflow-serving-tui";
import { confirmText, pendingConfirmOf } from "../lib/confirm-action";
import { wrapText } from "../lib/text";
import { Floating } from "../ui/Floating";
import type { WorkflowChunk } from "../bridge/rpc-types.gen";

interface StepRow {
  name: string;
  status: string;
  elapsedSeconds?: number;
  gpuSeconds?: number;
  jobId?: string;
  error?: string;
  /** The step's serve badge (ADR-123 slice 5d); absent when the run's
   * serving block does not name the step. */
  serve?: string;
}

const MAX_CHUNK_ROWS = 8;

function _asRecord(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === "object" ? (v as Record<string, unknown>) : undefined;
}

function _num(v: unknown): number | undefined {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : undefined;
}

/** Normalize the execution's result steps (map or list) into display rows.
 * Anything missing stays undefined — a step with no sacct stamp keeps no cost. */
export function mapExecutionSteps(exec: Record<string, unknown>): StepRow[] {
  const results = _asRecord(exec.results) ?? {};
  const raw = results.steps ?? exec.steps;
  const source: Array<[string, Record<string, unknown>]> = Array.isArray(raw)
    ? raw.map((v, i) => [String(i), _asRecord(v) ?? {}])
    : raw && typeof raw === "object"
      ? Object.entries(raw as Record<string, unknown>).map(([k, v]) => [k, _asRecord(v) ?? {}])
      : [];
  return source.slice(0, 32).map(([key, step]) => {
    const extra = _asRecord(step.extra) ?? {};
    const slurm = _asRecord(extra.slurm) ?? {};
    const error =
      typeof step.error === "string" ? step.error
      : typeof step.stderr_tail === "string" ? step.stderr_tail
      : undefined;
    return {
      name: String(step.name ?? step.step_name ?? key),
      status: String(step.status ?? "?"),
      elapsedSeconds: _num(slurm.elapsed_seconds) ?? _num(step.elapsed_seconds),
      gpuSeconds: _num(slurm.gpu_seconds),
      jobId: typeof slurm.job_id === "string" ? slurm.job_id : undefined,
      error,
    };
  });
}

/** The rows with each step's serve badge from the run's serving block
 * (`mapExecutionSteps` stays as it was); the same rows without a view.
 *
 * UMRS adds a step to the record only when the step starts, so a step the
 * serving block names before then (planned, deferred, waiting) has no row:
 * it gets a `pending` row after the recorded ones, in `order` (the cached
 * definition's step names) when given, else in the block's own order. */
export function withServe(rows: StepRow[], view: ServingView | null, ascii = false, order?: readonly string[]): StepRow[] {
  if (!view) return rows;
  const badged = rows.map((row) => {
    const serve = stepBadge(view, row.name, { ascii });
    return serve ? { ...row, serve } : row;
  });
  return [...badged, ...unrecordedRows(rows, view, ascii, order)];
}

/** A `pending` row for each step the serving block names that the record
 * has no row for. */
function unrecordedRows(rows: StepRow[], view: ServingView, ascii: boolean, order?: readonly string[]): StepRow[] {
  const recorded = new Set(rows.map((row) => row.name));
  const named = Object.keys(view.steps);
  const ordered = order ? [...order.filter((name) => named.includes(name)), ...named.filter((name) => !order.includes(name))] : named;
  return ordered
    .filter((name) => !recorded.has(name))
    .map((name) => ({ name, status: "pending", serve: stepBadge(view, name, { ascii }) }));
}

/** The serving section's lines: one notice when UMRS cannot say, else the
 * header and one line per endpoint cut to `width` display cells; [] for
 * nothing to show. */
export function servingLines(view: ServingView | null, width: number, ascii = false): string[] {
  if (!view) return [];
  const note = servingNotice(view);
  if (note) return [note];
  if (view.endpoints.length === 0) return [];
  return [servingHeader(view), ...view.endpoints.map((row) => `  ${fitCells(endpointLine(row, { ascii }), width - 2)}`)];
}

export function costSummary(rows: StepRow[]): { measuredGpuSeconds: number; unmeasured: number } {
  let measured = 0;
  let unmeasured = 0;
  for (const row of rows) {
    if (row.gpuSeconds !== undefined) measured += row.gpuSeconds;
    else if (statusForStep(row.status) === "completed") unmeasured += 1;
  }
  return { measuredGpuSeconds: measured, unmeasured };
}

function StepLine(props: { row: StepRow }) {
  const tail = () => {
    const bits: string[] = props.row.serve ? [props.row.serve] : [];
    if (props.row.elapsedSeconds !== undefined) bits.push(`${Math.round(props.row.elapsedSeconds)}s`);
    if (props.row.gpuSeconds !== undefined) bits.push(`gpu ${props.row.gpuSeconds.toFixed(1)}s`);
    if (props.row.error) bits.push(clipOneLine(props.row.error, 48));
    return bits.join(" · ");
  };
  return (
    <box flexDirection="column">
      <box height={1} overflow="hidden">
        <text fg={palette.fg}>
          {`  ${statusIcon(props.row.status)} ${props.row.name} · ${props.row.status}${tail() ? ` · ${tail()}` : ""}`}
        </text>
      </box>
    </box>
  );
}

function ChunkLine(props: { chunk: WorkflowChunk }) {
  return (
    <box height={1} overflow="hidden">
      <text fg={palette.fg}>
        {`  #${props.chunk.index} · ${props.chunk.execution_id} · ${props.chunk.status} · ${props.chunk.items} item(s)`}
      </text>
    </box>
  );
}

export function WorkflowExecOverlay() {
  const dims = useTerminalDims();
  const execId = () => workspace.execDetailId;

  const exec = createMemo(() => {
    const id = execId();
    return id
      ? (umrsWorkflowStore.activeExecutions[id] as unknown as Record<string, unknown> | undefined)
      : undefined;
  });

  const ascii = servingAscii();
  const serving = createMemo(() => shownServing(exec()));
  /** Cached definition topology for the DAG (`workflow.package`, fetched at
   * overlay-open in the work route): undefined until it lands, absent on
   * error — buildExecDag degrades to the honestly labeled linear chain. */
  const definitionSteps = createMemo(() => {
    const e = exec();
    const key = e ? runDefinitionKey(e as VersionedRun) : undefined;
    return (key ? umrsWorkflowStore.definitions[key] : undefined)?.steps ?? null;
  });
  const recordRows = createMemo(() => mapExecutionSteps(exec() ?? {}));
  const rows = createMemo(() =>
    withServe(recordRows(), serving(), ascii, definitionSteps()?.map((step) => step.name)),
  );
  const execution = createMemo(() => {
    const id = execId();
    return id ? umrsWorkflowStore.activeExecutions[id] : undefined;
  });
  const chunks = createMemo(() => execution()?.chunks ?? []);
  const innerWidth = () => Math.max(30, Math.floor(dims().width * 0.72) - 4);
  const servingText = createMemo(() => servingLines(serving(), innerWidth(), ascii));
  const cost = createMemo(() => costSummary(rows()));

  // The drawing keeps the record's rows: the definition (or the record's
  // own order) decides its nodes, not the serving block.
  const dagModel = createMemo(() =>
    buildExecDag({ rows: recordRows(), definitionSteps: definitionSteps(), width: innerWidth(), serving: serving() }),
  );


  /** The pending "Cancel workflow run …?" of this overlay (D5), wrapped:
   * `x` asks here, as `c` does in the run list. */
  const confirmRows = createMemo(() => {
    const pending = pendingConfirmOf("overlay:exec");
    return pending ? wrapText(confirmText(pending), innerWidth(), 4) : [];
  });

  const header = createMemo(() => {
    const e = exec();
    if (!e) return undefined;
    // ADR-113 D-4: the version and code digest this run pinned.
    const name = runLabelWithDigest(e as VersionedRun);
    const status = String(e.status ?? "?");
    const progress = progressSuffix(e.progress, " · ");
    return {
      title: `${name} · ${String(execId() ?? "").slice(0, 12)}`,
      statusLine: `status: ${status}${progress}`,
    };
  });

  return (
    <Show when={execId()}>
      <Floating
        position="absolute"
        width="72%"
        left="14%"
        top="8%"
        flexDirection="column"
        padding={2}
      >
        <text fg={palette.accent}>workflow execution — Esc closes · T traces · x cancel</text>
        <Show when={confirmRows().length > 0} fallback={<box height={1} marginTop={1} />}>
          <box flexDirection="column" flexShrink={0} marginTop={1}>
            <For each={confirmRows()}>
              {(row) => (
                <box height={1} overflow="hidden">
                  <text fg={palette.accent}>{row}</text>
                </box>
              )}
            </For>
          </box>
        </Show>
        <Show when={header()} fallback={<text fg={palette.fgDim}>loading execution…</text>}>
          <box height={1} overflow="hidden">
            <text fg={palette.fg}>{header()!.title}</text>
          </box>
          <box height={1} overflow="hidden">
            <text fg={palette.fg}>{header()!.statusLine}</text>
          </box>
        </Show>
        <scrollbox flexGrow={1} scrollY overflow="hidden">
          <Show when={dagModel()}>
            {(dag) => (
              <>
                <box height={1} marginTop={1}>
                  <text fg={palette.accent2}>{dag().header}</text>
                </box>
                <For each={dag().lines}>
                  {(line) => (
                    <box height={1} overflow="hidden">
                      <text fg={palette.fg}>{line}</text>
                    </box>
                  )}
                </For>
              </>
            )}
          </Show>
          <Show when={servingText().length > 0}>
            <box height={1} marginTop={1} overflow="hidden">
              <text fg={servingText().length > 1 ? palette.accent2 : palette.fgDim}>{servingText()[0]}</text>
            </box>
            <For each={servingText().slice(1)}>
              {(line) => (
                <box height={1} overflow="hidden">
                  <text fg={palette.fg}>{line}</text>
                </box>
              )}
            </For>
          </Show>
          <Show when={chunks().length > 0}>
            <box height={1} marginTop={1}>
              <text fg={palette.accent2}>chunks (child runs)</text>
            </box>
            <For each={chunks().slice(0, MAX_CHUNK_ROWS)}>
              {(chunk) => <ChunkLine chunk={chunk} />}
            </For>
            <Show when={chunks().length > MAX_CHUNK_ROWS}>
              <text fg={palette.fgDim}>
                {`  … ${chunks().length - MAX_CHUNK_ROWS} more chunk(s)`}
              </text>
            </Show>
          </Show>
          <box height={1} marginTop={1}>
            <text fg={palette.accent2}>steps</text>
          </box>
          <Show
            when={rows().length > 0}
            fallback={<text fg={palette.fgDim}>  (no step rows on this execution yet)</text>}
          >
            <For each={rows()}>{(row) => <StepLine row={row} />}</For>
          </Show>
        </scrollbox>
        <box height={1} marginTop={1}>
          <text fg={palette.fgDim}>
            {cost().measuredGpuSeconds > 0
              ? `cost (sacct-measured): gpu ${cost().measuredGpuSeconds.toFixed(1)}s${cost().unmeasured > 0 ? ` · ${cost().unmeasured} completed step(s) unmeasured` : ""}`
              : cost().unmeasured > 0
                ? `cost: ${cost().unmeasured} completed step(s) unmeasured (sacct stamp absent — never approximated)`
                : ""}
          </text>
        </box>
      </Floating>
    </Show>
  );
}
