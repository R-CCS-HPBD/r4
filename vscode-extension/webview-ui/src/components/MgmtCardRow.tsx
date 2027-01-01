/**
 * Management card row (M5) — Transcript renderer for mgmt-card.v1 query
 * answers arriving from the bridge. Same card kinds and same row content
 * as the v3/tui-js TUIs; one component per kind. Cards stay read-only except
 * for wf-show navigation to the existing Studio run form (never execution).
 *
 * Card kinds: wf-list, wf-show, wf-run, wf-results, wf-export, loop-list, loop-status,
 * session-view, knowledge-status, knowledge-detail, knowledge-graph,
 * request-op.
 */
import {
  knowledgeGraphListRows,
  knowledgeInventoryRows,
  knowledgeStatusRows,
  loopIterationRows,
  loopListRows,
  loopStatusRows,
  sessionViewRows,
  statusIcon,
  wfDefinitionRows,
  wfDetailSteps,
  wfListRows,
  wfResultsRows,
} from '@/lib/mgmt-card-format';
import type { UiEvent } from '@/state/store';
import type { MgmtCardMessage, MgmtRow, WfExportResponse } from '@/types/protocol';

type WorkflowOpenHandler = (workflowName: string) => void;

/** Return the described workflow name, including the nested describe shape. */
export function workflowDefinitionName(payload: unknown): string | undefined {
  const outer = (payload !== null && typeof payload === 'object' ? payload : {}) as {
    workflow_name?: unknown;
    describe?: unknown;
  };
  const describe = (outer.describe !== null && typeof outer.describe === 'object' ? outer.describe : {}) as {
    workflow_name?: unknown;
  };
  const name = describe.workflow_name ?? outer.workflow_name;
  if (typeof name !== 'string' || name.trim().length === 0) return undefined;
  return name.trim();
}

/** Navigate to the existing Studio run form without starting a workflow. */
export function openWorkflowDefinition(
  dispatch: (event: UiEvent) => void,
  workflowName: string,
): void {
  dispatch({ type: 'ui/tab', tab: 'studio' });
  dispatch({ type: 'ui/studioPanel', panel: 'executions' });
  dispatch({ type: 'ui/selectWorkflow', workflowName });
}

const KIND_TITLES: Record<MgmtCardMessage['kind'], string> = {
  'wf-list': 'UMRS workflows',
  'wf-show': 'workflow describe',
  'wf-run': 'workflow run',
  'wf-results': 'workflow results',
  'wf-export': 'workflow export',
  'loop-list': 'research loops',
  'loop-status': 'loop detail',
  'session-view': 'research session view',
  'knowledge-status': 'knowledge graph status',
  'knowledge-detail': 'knowledge inventory',
  'knowledge-graph': 'registered knowledge graphs',
  'request-op': 'approval event',
};

const KIND_BODIES: Record<MgmtCardMessage['kind'], React.ComponentType<{ payload: unknown }>> = {
  'wf-list': WfListBody,
  'wf-show': WfShowBody,
  'wf-run': WfRunBody,
  'wf-results': WfResultsBody,
  'wf-export': WfExportBody,
  'loop-list': LoopListBody,
  'loop-status': LoopStatusBody,
  'session-view': SessionViewBody,
  'knowledge-status': KnowledgeStatusBody,
  'knowledge-detail': KnowledgeDetailBody,
  'knowledge-graph': KnowledgeGraphBody,
  'request-op': RequestOpBody,
};

/** Column pair table row. */
function KvRow({ row }: { row: MgmtRow }) {
  return (
    <div className="r4-mgmt-row">
      <span className="r4-mgmt-k">{row.key}:</span>
      <span className="r4-mgmt-v">{row.value}</span>
    </div>
  );
}

/** Status badge chip, paralleling the tool-card badges. */
function StatusBadge({ status }: { status?: string }) {
  const s = (status ?? '').toLowerCase();
  const ok = s.startsWith('succ') || ['ok', 'done', 'completed'].includes(s);
  const variant = ['failed', 'error'].includes(s) ? 'r4-badge-error' : ok ? 'r4-badge-ok' : 'r4-badge-warn';
  return <span className={`r4-chip ${variant}`}>{statusIcon(status)} {status ?? 'unknown'}</span>;
}

export default function MgmtCardRow({
  card,
  onOpenWorkflow,
}: {
  card: MgmtCardMessage;
  onOpenWorkflow?: WorkflowOpenHandler;
}) {
  const title = KIND_TITLES[card.kind];

  if (card.status === 'pending') {
    return (
      <div className="r4-mgmt-card r4-anim-enter">
        <div className="r4-mgmt-header">
          <span className="r4-mgmt-title">{title}</span>
          <span className="r4-spin" aria-label="loading" />
        </div>
      </div>
    );
  }
  if (card.status === 'error') {
    return (
      <div className="r4-mgmt-card r4-anim-enter r4-mgmt-error">
        <div className="r4-mgmt-header">
          <span className="r4-mgmt-title">{title}</span>
          <span className="r4-chip r4-badge-error">error</span>
        </div>
        <pre className="r4-mgmt-error-text">{card.error ?? 'unknown error'}</pre>
      </div>
    );
  }

  const payload = card.payload;
  const Body = KIND_BODIES[card.kind];

  return (
    <div className="r4-mgmt-card r4-anim-enter">
      <div className="r4-mgmt-header">
        <span className="r4-mgmt-title">{title}</span>
      </div>
      <Body payload={payload} />
      {card.kind === 'wf-show' && (
        <WfShowOpenButton payload={payload} onOpenWorkflow={onOpenWorkflow} />
      )}
    </div>
  );
}

function WfShowOpenButton({
  payload,
  onOpenWorkflow,
}: {
  payload: unknown;
  onOpenWorkflow?: WorkflowOpenHandler;
}) {
  const workflowName = workflowDefinitionName(payload);
  if (!workflowName || !onOpenWorkflow) return null;
  return (
    <div className="r4-mgmt-foot">
      <button
        type="button"
        className="r4-btn"
        onClick={() => onOpenWorkflow(workflowName)}
      >
        Open in Studio
      </button>
    </div>
  );
}

function WfListBody({ payload }: { payload: unknown }) {
  const { rows, total } = wfListRows(payload);
  return (
    <>
      {rows.map((row, i) => (
        <div key={i} className="r4-mgmt-row">
          <span className="r4-mgmt-v">{row[0]} {row[1] ? <span className="r4-mgmt-dim">[{row[1]}]</span> : null}</span>
          <span className="r4-mgmt-dim">{row[2]}</span>
        </div>
      ))}
      <div className="r4-mgmt-foot">{total} workflow(s) total</div>
    </>
  );
}

function WfShowBody({ payload }: { payload: unknown }) {
  const { header, run, runHint, parameters, graph, graphNote } = wfDefinitionRows(payload);
  return (
    <>
      {header.map((row) => <KvRow key={row.key} row={row} />)}
      <div className="r4-mgmt-dim">run</div>
      <div className="r4-mgmt-row"><span className="r4-mgmt-v">{run.command}</span></div>
      <div className="r4-mgmt-dim">{runHint}</div>
      <div className="r4-mgmt-dim">parameters ({parameters.length})</div>
      {parameters.length === 0 ? (
        <div className="r4-mgmt-dim">no parameters declared</div>
      ) : parameters.map((row) => <KvRow key={row.key} row={row} />)}
      <div className="r4-mgmt-dim">graph ({graph.length} steps)</div>
      {graph.map((row, index) => <KvRow key={`${row.key}-${index}`} row={row} />)}
      {graphNote && <div className="r4-mgmt-dim">{graphNote}</div>}
    </>
  );
}

function WfRunBody({ payload }: { payload: unknown }) {
  const { header, steps } = wfDetailSteps(payload);
  const status = header.find((r) => r.key === 'status')?.value;
  return (
    <>
      <div className="r4-mgmt-row">
        <span className="r4-mgmt-dim">run status</span> <StatusBadge status={status} />
      </div>
      {header.filter((r) => r.key !== 'status').map((row) => <KvRow key={row.key} row={row} />)}
      {steps.length > 0 && <div className="r4-mgmt-dim">steps:</div>}
      {steps.map((step, i) => (
        <div key={i} className="r4-mgmt-row">
          <StatusBadge status={step.status} />
          <span className="r4-mgmt-v"> {step.name} </span>
          <span className="r4-mgmt-dim">{step.duration ?? ''}</span>
        </div>
      ))}
    </>
  );
}

function WfExportBody({ payload }: { payload: unknown }) {
  const p = (payload ?? {}) as WfExportResponse;
  return (
    <>
      <KvRow row={{ key: 'workflow', value: p.workflow_name ?? '?' }} />
      <KvRow row={{ key: 'saved', value: p.path ?? '?' }} />
      {typeof p.files === 'number' && <KvRow row={{ key: 'files', value: String(p.files) }} />}
      {typeof p.excluded === 'number' && <KvRow row={{ key: 'excluded', value: String(p.excluded) }} />}
      <div className="r4-mgmt-dim">container images not included</div>
    </>
  );
}

function WfResultsBody({ payload }: { payload: unknown }) {
  const rows = wfResultsRows(payload);
  return rows.map((row) => <KvRow key={row.key} row={row} />);
}

function LoopListBody({ payload }: { payload: unknown }) {
  const { rows, active, runtime } = loopListRows(payload);
  return (
    <>
      {rows.map((row) => (
        <div key={row[0]} className="r4-mgmt-row">
          <StatusBadge status={row[1]} />
          <span className="r4-mgmt-v"> {row[0]} </span>
          <span className="r4-mgmt-dim">{row[2]} · {row[3]}</span>
        </div>
      ))}
      <div className="r4-mgmt-foot">
        {rows.length} loop(s) · {active} active{runtime ? ` · runtime ${runtime}` : ''}
      </div>
    </>
  );
}

function LoopStatusBody({ payload }: { payload: unknown }) {
  const rows = loopStatusRows(payload);
  const iterations = loopIterationRows(payload);
  const status = rows.find((r) => r.key === 'status')?.value;
  return (
    <>
      <div className="r4-mgmt-row">
        <span className="r4-mgmt-dim">status</span> <StatusBadge status={status} />
      </div>
      {rows.filter((r) => r.key !== 'status').map((row) => <KvRow key={row.key} row={row} />)}
      {iterations.length > 0 && <div className="r4-mgmt-dim">recent iterations:</div>}
      {iterations.map((row, i) => (
        <div key={i} className="r4-mgmt-row">
          <span className="r4-mgmt-k">{row[0]}</span>
          <span className="r4-mgmt-v">{row[1]}</span>
        </div>
      ))}
    </>
  );
}

function SessionViewBody({ payload }: { payload: unknown }) {
  const rows = sessionViewRows(payload);
  return rows.map((row) => <KvRow key={row.key} row={row} />);
}

function KnowledgeStatusBody({ payload }: { payload: unknown }) {
  const rows = knowledgeStatusRows(payload);
  return rows.map((row) => <KvRow key={row.key} row={row} />);
}

function KnowledgeDetailBody({ payload }: { payload: unknown }) {
  const { nodes, edges, patterns, lessons, backend } = knowledgeInventoryRows(payload);
  return (
    <>
      <KvRow row={{ key: 'nodes', value: String(nodes) }} />
      <KvRow row={{ key: 'edges', value: String(edges) }} />
      <KvRow row={{ key: 'patterns', value: String(patterns) }} />
      <KvRow row={{ key: 'lessons', value: String(lessons) }} />
      {backend && <KvRow row={{ key: 'runtime', value: backend }} />}
    </>
  );
}

function KnowledgeGraphBody({ payload }: { payload: unknown }) {
  const rows = knowledgeGraphListRows(payload);
  if (rows.length === 0) return <div className="r4-mgmt-dim">no graphs</div>;
  return (
    <>
      {rows.map((row) => (
        <div key={row[0]} className="r4-mgmt-row">
          <span className="r4-mgmt-v">{row[0]} {row[1] ? <span className="r4-mgmt-dim">[{row[1]}]</span> : null} </span>
          <span className="r4-mgmt-dim">{row[2]} · {row[3]}</span>
        </div>
      ))}
    </>
  );
}

function RequestOpBody({ payload }: { payload: unknown }) {
  const p = (payload ?? {}) as { tool?: string; decision?: string };
  const decision = p.decision ?? '?';
  const label =
    decision === 'yes'
      ? 'gate approved'
      : decision === 'always'
        ? 'gate approved (always)'
        : 'gate rejected';
  return (
    <div className="r4-mgmt-row">
      <span className={decision === 'no' ? 'r4-chip r4-badge-error' : 'r4-chip r4-badge-ok'}>◔ {label}</span>
      <span className="r4-mgmt-dim"> · {p.tool ?? 'workflow gate'}</span>
    </div>
  );
}
