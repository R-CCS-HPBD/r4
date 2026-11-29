import type { FetchOutputArtifactOptions } from "../../files/output-artifact";
import { useWorkflowExecution } from "../hooks/useWorkflowExecution";
import type { WorkflowClient } from "../client";
import type { ExecutionProjection } from "../projection";
import type { WorkflowPlan } from "../types";
import { WorkflowErrorAlert } from "./WorkflowErrorAlert";
import { WorkflowResultsPanel } from "./WorkflowResultsPanel";
import { WorkflowReviewGate } from "./WorkflowReviewGate";
import { workflowJson } from "./workflowDisplay";

export interface WorkflowExecutionPanelProps {
  client: WorkflowClient;
  executionId: string;
  plan: WorkflowPlan | null;
  outputArtifactFetch: FetchOutputArtifactOptions["fetch"];
}

function ExecutionStatus({ execution }: { execution: ExecutionProjection }): React.JSX.Element {
  return (
    <div className="r4-workflow-execution-status" role="status" aria-live="polite">
      <h3>Durable execution {execution.executionId}: {execution.status}</h3>
      <dl className="r4-workflow-execution-fields">
        <div><dt>Durable job</dt><dd>{execution.durableJobId}</dd></div>
        <div><dt>Definition</dt><dd>{execution.workflowName}@{execution.workflowVersion}</dd></div>
        <div><dt>Source SHA-256</dt><dd><code>{execution.sourceSha256}</code></dd></div>
        <div><dt>Progress</dt><dd>{execution.progress ?? "not returned"}</dd></div>
        <div><dt>Terminal owner status</dt><dd>{String(execution.statusIsTerminal)}</dd></div>
      </dl>
      {execution.error !== null && execution.error !== undefined ? <pre>{workflowJson(execution.error)}</pre> : null}
    </div>
  );
}

function ExecutionSteps({ execution }: { execution: ExecutionProjection }): React.JSX.Element {
  return (
    <div className="r4-workflow-table-scroll">
      <table className="r4-workflow-dag">
        <caption>Durable DAG step projections</caption>
        <thead><tr><th>Step</th><th>Status</th><th>Progress</th><th>Started at</th><th>Finished at</th><th>Error</th></tr></thead>
        <tbody>
          {execution.steps.map((step) => (
            <tr key={step.name} data-step-status={step.status}>
              <th scope="row">{step.name}</th><td>{step.status}</td><td>{step.progress ?? "—"}</td>
              <td>{step.startedAt ?? "—"}</td><td>{step.finishedAt ?? "—"}</td><td>{workflowJson(step.error)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function WorkflowExecutionPanel({
  client,
  executionId,
  plan,
  outputArtifactFetch,
}: WorkflowExecutionPanelProps): React.JSX.Element {
  const state = useWorkflowExecution(client, executionId, plan);
  const busy = state.polling || state.deciding || state.artifactsBusy;
  return (
    <section className="r4-workflow-execution" aria-labelledby="r4-workflow-execution-title" aria-busy={busy}>
      <h2 id="r4-workflow-execution-title">Durable execution</h2>
      {state.polling ? <p role="status">Reading bounded owner status…</p> : null}
      {state.execution ? <ExecutionStatus execution={state.execution} /> : null}
      <WorkflowErrorAlert error={state.error} />
      {state.execution ? <ExecutionSteps execution={state.execution} /> : null}
      {state.execution ? <WorkflowReviewGate gate={state.execution.reviewGate} deciding={state.deciding} onDecision={state.decide} /> : null}
      {plan?.grantId ? (
        <p className="r4-workflow-grant-note">
          grant_recommit_unsupported: read this existing execution or create a fresh plan if the outcome is uncertain. No
          automatic second commit is sent.
        </p>
      ) : null}
      <WorkflowResultsPanel
        results={state.results}
        busy={state.artifactsBusy}
        downloadNote={state.downloadNote}
        outputArtifactFetch={outputArtifactFetch}
      />
    </section>
  );
}
