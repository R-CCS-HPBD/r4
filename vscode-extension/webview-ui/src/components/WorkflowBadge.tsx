import type { ExecutionSnapshot, WorkflowDescribe } from '@/types/protocol';
import { useApp, useAppDispatch, type UiEvent } from '@/state/store';

/** The same non-terminal statuses used by the console's live execution poll. */
const LIVE_EXECUTION_STATUSES = new Set([
  'queued',
  'submitted',
  'pending',
  'planned',
  'provisioning',
  'running',
  'waiting_approval',
]);

const SETTLED_STEP_STATUSES = new Set(['completed', 'succeeded', 'success', 'ok', 'done', 'skipped']);

type WorkflowDescribes = Record<string, WorkflowDescribe | { error: string }>;

export interface StepProgress {
  done: number;
  total: number;
  totalKnown: boolean;
}

export interface WorkflowBadgeModel {
  executionId: string;
  label: string;
}

/** True while an execution is still moving; terminal and unknown statuses hide it. */
export function executionIsLive(status: string | undefined): boolean {
  return LIVE_EXECUTION_STATUSES.has((status ?? '').toLowerCase());
}

function executionIsRunning(execution: ExecutionSnapshot): boolean {
  return executionIsLive(execution.status) && execution._stale !== true;
}

function startedKey(execution: ExecutionSnapshot): number {
  const stamp = execution.started_at ?? execution.submitted_at;
  return typeof stamp === 'number' ? stamp : Number.NaN;
}

/** A known start wins; ties and missing stamps use the later store row. */
function isNewer(candidate: ExecutionSnapshot, best: ExecutionSnapshot): boolean {
  const candidateStart = startedKey(candidate);
  const bestStart = startedKey(best);
  if (Number.isNaN(bestStart)) return true;
  return !Number.isNaN(candidateStart) && candidateStart >= bestStart;
}

/** Most recent live execution, never a completed fallback. */
export function latestLiveExecution(
  executions: readonly ExecutionSnapshot[],
): ExecutionSnapshot | undefined {
  let best: ExecutionSnapshot | undefined;
  for (const execution of executions) {
    if (!executionIsRunning(execution)) continue;
    if (!best || isNewer(execution, best)) best = execution;
  }
  return best;
}

function stepRows(execution: ExecutionSnapshot): Array<Record<string, unknown>> {
  const results = execution.results;
  const raw = results && typeof results === 'object' && !Array.isArray(results)
    ? (results as Record<string, unknown>).steps ?? execution.steps
    : execution.steps;
  const rows = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object'
      ? Object.values(raw as Record<string, unknown>)
      : [];
  return rows.filter((row): row is Record<string, unknown> => Boolean(row && typeof row === 'object'));
}

function definitionFor(
  execution: ExecutionSnapshot,
  describes: WorkflowDescribes,
): WorkflowDescribe | undefined {
  const name = execution.workflow_name;
  if (!name) return undefined;
  const version = execution.workflow_version;
  const entry = (version ? describes[`${name}@${String(version)}`] : undefined) ?? describes[name];
  return entry && !('error' in entry) ? entry : undefined;
}

/** Completed/total steps; the definition supplies the total while a run is partial. */
export function stepProgress(
  execution: ExecutionSnapshot,
  describes: WorkflowDescribes = {},
): StepProgress {
  const rows = stepRows(execution);
  const done = rows.filter((row) => SETTLED_STEP_STATUSES.has(String(row.status ?? '').toLowerCase())).length;
  const definition = definitionFor(execution, describes);
  const declared = definition?.steps?.length;
  const explicit = execution.steps_total;
  if (typeof explicit === 'number' && Number.isFinite(explicit)) {
    return { done, total: Math.max(done, explicit), totalKnown: true };
  }
  if (typeof declared === 'number') return { done, total: Math.max(done, declared), totalKnown: true };
  return { done, total: rows.length, totalKnown: false };
}

/** Pure view model for the status bar, or null when the badge must hide. */
export function workflowBadgeModel(
  executions: readonly ExecutionSnapshot[],
  describes: WorkflowDescribes = {},
): WorkflowBadgeModel | null {
  const live = executions.filter(executionIsRunning);
  const latest = latestLiveExecution(live);
  if (!latest) return null;
  const head = `▶ ${live.length} workflow${live.length === 1 ? '' : 's'}`;
  const progress = stepProgress(latest, describes);
  const suffix = progress.total > 0
    ? ` · ◐ ${progress.done}/${progress.total}${progress.totalKnown ? '' : '+'}`
    : '';
  return { executionId: latest.execution_id, label: head + suffix };
}

/** Open the latest live graph in Studio's Executions panel. */
export function openWorkflowExecution(
  dispatch: (event: UiEvent) => void,
  executionId: string,
): void {
  dispatch({ type: 'ui/tab', tab: 'studio' });
  dispatch({ type: 'ui/studioPanel', panel: 'executions' });
  dispatch({ type: 'ui/focusExecution', executionId });
}

export default function WorkflowBadge() {
  const { studio } = useApp();
  const dispatch = useAppDispatch();
  const model = workflowBadgeModel(studio.executions, studio.workflowDescribes);
  if (!model) return null;
  return (
    <button
      type="button"
      className="r4-workflow-badge"
      aria-label={`${model.label} — open latest live execution in Studio`}
      title="Open latest live execution in Studio"
      onClick={() => openWorkflowExecution(dispatch, model.executionId)}
    >
      {model.label}
    </button>
  );
}
