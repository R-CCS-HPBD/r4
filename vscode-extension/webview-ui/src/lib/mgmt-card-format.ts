/**
 * mgmt-card.v1 formatters — webview port of packages/r4-tui-v3/src/lib/
 * mgmt-card-format.ts (pure functions; identical mapping rules so the three
 * surfaces render the same content from the same server payloads).
 */
import type {
  KnowledgeGraphEntry,
  KnowledgeInventory,
  KnowledgeStatus,
  LoopListResponse,
  LoopStatusResponse,
  MgmtRow,
  SessionViewResponse,
  WfListResponse,
  WfRunDetail,
  WorkflowDescribe,
} from '@/types/protocol';
import { cardTriggerCommand } from '../../../../packages/r4-tui-v3/src/lib/workflow-card-rows';
import type { WorkflowDefinitionDetail } from '../../../../packages/r4-tui-v3/src/lib/workflow-def-types';

export type MgmtCardKind =
  | 'wf-list'
  | 'wf-show'
  | 'wf-run'
  | 'wf-results'
  | 'loop-list'
  | 'loop-status'
  | 'session-view'
  | 'knowledge-status'
  | 'knowledge-detail'
  | 'knowledge-graph'
  | 'request-op';

function trunc(value: string, max: number): string {
  if (max <= 0) return '';
  if (value.length <= max) return value;
  if (max === 1) return '…';
  return `${value.slice(0, max - 1)}…`;
}

/** Status markers consistent across all surfaces. */
export function statusIcon(status: string | undefined): string {
  const s = (status ?? '').toLowerCase();
  if (s === 'failed' || s === 'error') return '✗';
  if (s === 'running' || s === 'in_progress' || s === 'pending') return '▶';
  if (s.startsWith('succ') || s === 'done' || s === 'ok' || s === 'completed') return '✓';
  if (s === 'cancelled' || s === 'canceled' || s === 'stopped') return '■';
  return '•';
}

/** [name, version-tag, one-line description] rows for a workflow list card. */
export function wfListRows(payload: unknown): { rows: string[][]; total: number } {
  const p = (payload ?? {}) as WfListResponse;
  const items = p.workflows ?? [];
  const rows = items.slice(0, 10).map((wf) => [
    trunc(String(wf.name ?? wf.workflow_name ?? ''), 36),
    String(wf.tags?.[0] ?? ''),
    trunc(String(wf.description ?? ''), 48),
  ]);
  return { rows, total: p.count ?? items.length };
}

export interface WfDefinitionRows {
  header: MgmtRow[];
  run: { command: string; required: number };
  runHint: string;
  parameters: MgmtRow[];
  graph: MgmtRow[];
  graphNote: string;
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : {};
}

function displayText(value: unknown): string {
  if (value === undefined || value === null) return '';
  return typeof value === 'string' ? value : String(value);
}

function defaultText(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value);
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function parameterType(schema: Record<string, unknown>): string {
  if (typeof schema.type === 'string') return schema.type;
  if (Array.isArray(schema.type)) return schema.type.map(displayText).join(' | ');
  return 'unspecified';
}

/** JSON Schema properties, retaining required/default state and descriptions. */
function wfDefinitionParameters(schema: unknown): MgmtRow[] {
  const root = record(schema);
  const properties = record(root.properties);
  const required = new Set(
    Array.isArray(root.required)
      ? root.required.filter((name): name is string => typeof name === 'string')
      : [],
  );
  return Object.entries(properties).map(([name, raw]) => {
    const definition = record(raw);
    const state = required.has(name) ? 'required' : 'optional';
    const defaultState = Object.prototype.hasOwnProperty.call(definition, 'default')
      ? `default: ${defaultText(definition.default)}`
      : 'no default';
    const description = displayText(definition.description ?? definition.title);
    return {
      key: name,
      value: [parameterType(definition), state, defaultState, description].filter(Boolean).join(' · '),
    };
  });
}

function stepName(step: unknown): string {
  return typeof step === 'string' ? step : displayText(record(step).name);
}

function stepDependencies(step: unknown): { declared: boolean; names: string[] } {
  const raw = record(step).depends_on;
  if (!Array.isArray(raw)) return { declared: false, names: [] };
  return {
    declared: true,
    names: raw.filter((name): name is string => typeof name === 'string'),
  };
}

/** Declared step rows; absent depends_on is not presented as a fabricated DAG. */
function wfDefinitionGraph(steps: unknown): { rows: MgmtRow[]; note: string } {
  const list = Array.isArray(steps) ? steps : [];
  const dependencies = list.map(stepDependencies);
  const hasDeclaration = dependencies.some((dependency) => dependency.declared);
  const hasEdges = dependencies.some((dependency) => dependency.names.length > 0);
  const rows = list.map((step, index) => ({
    key: stepName(step),
    value: dependencies[index]!.names.length
      ? `after ${dependencies[index]!.names.join(', ')}`
      : 'root',
  }));
  const note = list.length === 0
    ? 'no steps declared'
    : !hasDeclaration
      ? 'no dependencies declared · declaration order'
      : !hasEdges
        ? 'no dependency edges declared'
        : '';
  return { rows, note };
}

/** All presentation data for wf-show, with no VS Code or bridge dependency. */
export function wfDefinitionRows(payload: unknown): WfDefinitionRows {
  const outer = record(payload);
  const describe = { ...outer, ...record(outer.describe) } as WorkflowDescribe;
  const header: MgmtRow[] = [];
  const push = (key: string, value: unknown) => {
    const text = displayText(value);
    if (text) header.push({ key, value: text });
  };
  push('workflow', describe.workflow_name ?? outer.workflow_name);
  push('version', describe.version);
  push('description', describe.description);
  const graph = wfDefinitionGraph(describe.steps);
  const run = cardTriggerCommand(describe as WorkflowDefinitionDetail);
  const runHint = run.required > 0
    ? `Fill the ${run.required} required value(s) after "=" before sending; do not submit empty values.`
    : 'No required parameters; optional defaults are kept. Add --param k=v to override a default.';
  return {
    header,
    run,
    runHint,
    parameters: wfDefinitionParameters(describe.parameter_schema),
    graph: graph.rows,
    graphNote: graph.note,
  };
}

/** Key/value header rows for a workflow run/status card. */
export function wfStatusRows(payload: unknown): MgmtRow[] {
  const p = (payload ?? {}) as Record<string, unknown>;
  const rows: MgmtRow[] = [];
  const push = (key: string, value: unknown) => {
    if (value === undefined || value === null || value === '') return;
    rows.push({ key, value: trunc(String(value), 64) });
  };
  push('execution', p.execution_id);
  push('workflow', p.workflow_name);
  push('status', p.status);
  if (typeof p.progress === 'number') push('progress', `${Math.round(p.progress * 100)}%`);
  push('error', p.error);
  return rows;
}

export type WfStepRow = { name: string; status: string; duration?: string };

/** Steps inside a wf-run card (from the execution payload's `steps` list). */
export function wfDetailSteps(payload: unknown): { header: MgmtRow[]; steps: WfStepRow[] } {
  const p = (payload ?? {}) as { execution?: WfRunDetail & { steps?: Array<Record<string, unknown>> } };
  const exec = (p.execution ?? {}) as Record<string, unknown>;
  const header = wfStatusRows(exec);
  const specs = (exec.steps ?? exec.step_results ?? exec.attempts ?? []) as Array<Record<string, unknown>>;
  const steps: WfStepRow[] = (Array.isArray(specs) ? specs : [])
    .slice(0, 12)
    .map((step, idx) => ({
      name: String(step.name ?? step.step_name ?? step.id ?? `step ${idx + 1}`),
      status: String(step.status ?? step.state ?? ''),
      duration:
        typeof step.duration_ms === 'number' ? `${Math.round(step.duration_ms / 1000)}s` : undefined,
    }));
  return { header, steps };
}

/** Native outputs listed on one card; the rest are counted in one row. */
const NATIVE_OUTPUT_LIMIT = 10;

/** WF results ≈ status rows + artifact/output counters or native outputs. */
export function wfResultsRows(payload: unknown): MgmtRow[] {
  const rows = wfStatusRows(payload);
  const p = (payload ?? {}) as Record<string, unknown>;
  if (isNativeResultsPayload(p)) return [...rows, ...wfNativeManifestRows(p)];
  if (Array.isArray(p.artifacts)) rows.push({ key: 'artifacts', value: `${p.artifacts.length} item(s)` });
  if (Array.isArray(p.outputs)) rows.push({ key: 'outputs', value: `${p.outputs.length} item(s)` });
  const manifest = record(p.result_manifest);
  if (isNativeResultsPayload(manifest)) {
    pushNativeOutputField(rows, 'manifest execution', manifest.execution_id);
    pushNativeOutputField(rows, 'manifest status', manifest.status);
    pushNativeOutputField(rows, 'manifest error', manifest.error);
    rows.push(...wfNativeManifestRows(manifest));
  }
  return rows;
}

/** Native manifests carry output object identities; legacy arrays carry step results. */
function isNativeResultsPayload(payload: Record<string, unknown>): boolean {
  if (!Array.isArray(payload.outputs)) return false;
  if (payload.schema_version !== undefined && payload.schema_version !== null) return true;
  return payload.outputs.some((output) => {
    if (typeof output !== 'object' || output === null) return false;
    const entry = output as Record<string, unknown>;
    return 'bucket' in entry && 'key' in entry;
  });
}

function wfNativeManifestRows(manifest: Record<string, unknown>): MgmtRow[] {
  const rows: MgmtRow[] = [];
  const outputs = Array.isArray(manifest.outputs) ? manifest.outputs : [];
  pushNativeOutputField(rows, 'manifest schema', manifest.schema_version);
  rows.push(...wfNativeOutputRows(outputs.slice(0, NATIVE_OUTPUT_LIMIT), manifest));
  // The manifest is one page: outputs_total counts the outputs of every page.
  const total = typeof manifest.outputs_total === 'number' ? manifest.outputs_total : 0;
  const hidden = Math.max(total, outputs.length) - Math.min(outputs.length, NATIVE_OUTPUT_LIMIT);
  if (hidden > 0) rows.push({ key: 'more outputs', value: `${hidden} not shown` });
  if (!rows.some((row) => row.key === 'verification')) {
    pushNativeOutputField(rows, 'verification', nativeVerification(manifest));
  }
  return rows;
}

function wfNativeOutputRows(outputs: unknown[], manifest: Record<string, unknown>): MgmtRow[] {
  const rows: MgmtRow[] = [];
  outputs.forEach((value, index) => {
    if (typeof value !== 'object' || value === null) return;
    const output = value as Record<string, unknown>;
    const name = `${nativeText(output.bucket)}/${nativeText(output.key)}`;
    rows.push({ key: `output ${index + 1}`, value: trunc(name, 160) });
    pushNativeOutputField(rows, 'role', output.role);
    pushNativeOutputField(rows, 'version', output.version_id ?? output.version);
    pushNativeOutputField(rows, 'etag', output.etag);
    pushNativeOutputField(rows, 'media type', output.media_type);
    pushNativeSize(rows, output.size_bytes ?? output.size);
    pushNativeChecksum(rows, output.checksum ?? nativeChecksum(manifest.checksums, output));
    pushNativeOutputField(rows, 'verification', nativeVerification(output));
  });
  return rows;
}

function nativeText(value: unknown): string {
  return value === undefined || value === null ? '' : String(value);
}

function pushNativeSize(rows: MgmtRow[], size: unknown): void {
  if (typeof size === 'number') rows.push({ key: 'size', value: `${size} bytes` });
}

function nativeChecksum(checksums: unknown, output: Record<string, unknown>): unknown {
  if (typeof checksums !== 'object' || checksums === null) return undefined;
  const values = checksums as Record<string, unknown>;
  return values[nativeText(output.key)] ?? values[`${nativeText(output.bucket)}/${nativeText(output.key)}`];
}

function pushNativeChecksum(rows: MgmtRow[], checksum: unknown): void {
  if (typeof checksum === 'string') {
    const separator = checksum.indexOf(':');
    const algorithm = separator > 0 ? checksum.slice(0, separator) : 'sha256';
    const value = separator > 0 ? checksum.slice(separator + 1) : checksum;
    pushNativeOutputField(rows, algorithm, value);
    return;
  }
  if (typeof checksum !== 'object' || checksum === null) return;
  const value = checksum as Record<string, unknown>;
  pushNativeOutputField(rows, String(value.algorithm ?? 'sha256'), value.value);
}

function nativeVerification(value: Record<string, unknown>): unknown {
  const verification = value.verification_state ?? value.verification_status ?? value.verification;
  if (typeof verification === 'object' && verification !== null) {
    const detail = verification as Record<string, unknown>;
    return detail.status ?? detail.state;
  }
  if (verification !== undefined && verification !== null) return verification;
  return nativeChecksumState(value.checksum);
}

function nativeChecksumState(checksum: unknown): unknown {
  if (typeof checksum !== 'object' || checksum === null) return undefined;
  return (checksum as Record<string, unknown>).state;
}

function pushNativeOutputField(rows: MgmtRow[], key: string, value: unknown): void {
  if (value === undefined || value === null || value === '') return;
  rows.push({ key, value: trunc(String(value), 160) });
}

/** [loop_id, status, i/max, goal] rows for the loop-list card. */
export function loopListRows(payload: unknown): { rows: string[][]; active: number; runtime?: string } {
  const p = (payload ?? {}) as LoopListResponse;
  const items = p.loops ?? [];
  const rows = items.slice(0, 10).map((loop) => [
    String(loop.loop_id ?? '?'),
    String(loop.status ?? ''),
    `${String(loop.current_iteration ?? 0)}/${String(loop.max_iterations ?? '∝')}`,
    trunc(String(loop.research_goal ?? ''), 44),
  ]);
  const active = p.active_count ?? 0;
  return { rows, active, runtime: p.runtime ?? undefined };
}

/** Detail rows for a single loop. */
export function loopStatusRows(payload: unknown): MgmtRow[] {
  const p = (payload ?? {}) as LoopStatusResponse;
  const rows: MgmtRow[] = [];
  const push = (key: string, value: unknown) => {
    if (value === undefined || value === null || value === '') return;
    rows.push({ key, value: trunc(String(value), 64) });
  };
  push('loop', p.loop_id);
  push('status', p.status);
  if (p.current_iteration !== undefined || p.max_iterations !== undefined) {
    push('iterations', `${String(p.current_iteration ?? 0)}/${String(p.max_iterations ?? '∝')}`);
  }
  push('phase', p.phase);
  push('project', p.project_id);
  push('runtime', p.runtime);
  push('created', p.created_at);
  push('error', p.error_message);
  return rows;
}

/** [iteration tag, one-line summary] rows for a loop's recent iterations. */
export function loopIterationRows(payload: unknown): string[][] {
  const p = (payload ?? {}) as LoopStatusResponse;
  const its = p.recent_iterations ?? [];
  return its.slice(0, 5).map((it, idx) => {
    const iter = it.iteration ?? idx + 1;
    const when = it.finished_at ?? it.started_at ?? '';
    const result = trunc(String(it.result_summary ?? it.hypothesis ?? it.status ?? ''), 60);
    return [`#${iter}${when ? ` · ${when}` : ''}`, result];
  });
}

/** Session-view rows: loops + knowledge digest + authority location. */
export function sessionViewRows(payload: unknown): MgmtRow[] {
  const p = (payload ?? {}) as SessionViewResponse;
  const rows: MgmtRow[] = [];
  const push = (key: string, value: unknown) => {
    if (value === undefined || value === null || value === '') return;
    rows.push({ key, value: trunc(String(value), 64) });
  };
  if (p.session_id) push('session', p.session_id);
  if (p.project_id) push('project', p.project_id);
  const loops = Array.isArray(p.loops) ? p.loops : [];
  if (loops.length) {
    push('loops', `${loops.length} registered`);
  }
  const digest = (p as { knowledge_digest?: Record<string, unknown> }).knowledge_digest;
  if (digest && typeof digest === 'object') {
    const nodes = (digest as Record<string, unknown>).nodes ?? (digest.nodes as Record<string, unknown> | undefined);
    if (nodes && typeof nodes === 'object') {
      const total = Object.values(nodes as Record<string, number>).reduce((a, b) => a + (Number(b) || 0), 0);
      push('knowledge', `${total} node(s)`);
    }
  }
  push('authority', p.authority_note ?? undefined);
  return rows;
}

/** Knowledge-graph status rows (nodes by label, edges, recent activity). */
export function knowledgeStatusRows(payload: unknown): MgmtRow[] {
  const p = (payload ?? {}) as KnowledgeStatus;
  const rows: MgmtRow[] = [];
  const push = (key: string, value: unknown) => {
    if (value === undefined || value === null || value === '') return;
    rows.push({ key, value: trunc(String(value), 64) });
  };
  const nodes = p.nodes_by_label ?? {};
  const totalNodes = Object.values(nodes).reduce((a, b) => a + (Number(b) || 0), 0);
  push('nodes', totalNodes);
  for (const [label, count] of Object.entries(nodes).slice(0, 4)) {
    push(`· ${label}`, count);
  }
  push('edges', p.edges ?? 0);
  push('last ingested', p.last_ingest_summary);
  if (p.growth_since_last !== undefined) push('growth', `+${String(p.growth_since_last)}`);
  push('runtime', p.runtime);
  return rows;
}

/** Session-local inventory numbers for the detail card. */
export function knowledgeInventoryRows(payload: unknown): KnowledgeInventory {
  const p = (payload ?? {}) as KnowledgeInventory;
  return {
    nodes: p.nodes ?? 0,
    edges: p.edges ?? 0,
    patterns: p.patterns ?? 0,
    lessons: p.lessons ?? 0,
    backend: p.backend ?? null,
  };
}

/** knowledge-graph card rows (name, kind, owner, description). */
export function knowledgeGraphListRows(payload: unknown): string[][] {
  const entries = ((payload ?? {}) as { graphs?: KnowledgeGraphEntry[] }).graphs ?? [];
  return entries.slice(0, 8).map((g) => [
    trunc(String(g.name ?? g.graph_id ?? ''), 20),
    String(g.kind ?? ''),
    trunc(String(g.owner ?? ''), 14),
    trunc(String(g.description ?? ''), 30),
  ]);
}
