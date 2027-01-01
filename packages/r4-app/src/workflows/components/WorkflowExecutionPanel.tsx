import type { FetchOutputArtifactOptions } from "../../files/output-artifact";
import { useWorkflowExecution } from "../hooks/useWorkflowExecution";
import type { WorkflowClient } from "../client";
import type { ExecutionProjection } from "../projection";
import type { WorkflowPlan } from "../types";
import { WorkflowErrorAlert } from "./WorkflowErrorAlert";
import { WorkflowResultsPanel, type OutputsLink } from "./WorkflowResultsPanel";
import { WorkflowReviewGate } from "./WorkflowReviewGate";
import { workflowJson, workflowProgress, workflowStatus, workflowStepError, workflowTime, workflowYesNo } from "./workflowDisplay";

export interface WorkflowExecutionPanelProps {
  client: WorkflowClient;
  executionId: string;
  plan: WorkflowPlan | null;
  outputArtifactFetch: FetchOutputArtifactOptions["fetch"];
  outputsLink?: OutputsLink;
}

function ExecutionStatus({ execution }: { execution: ExecutionProjection }): React.JSX.Element {
  return (
    <div className="r4-workflow-execution-status" role="status" aria-live="polite" data-run-status={execution.status}>
      <h3>Run {execution.executionId}: {workflowStatus(execution.status)}</h3>
      <dl className="r4-workflow-execution-fields">
        <div><dt>Workflow</dt><dd>{execution.workflowName}@{execution.workflowVersion}</dd></div>
        <div><dt>Progress</dt><dd>{workflowProgress(execution.progress)}</dd></div>
        <div><dt>Finished</dt><dd>{workflowYesNo(execution.statusIsTerminal)}</dd></div>
      </dl>
      {execution.error !== null && execution.error !== undefined ? <pre>{workflowJson(execution.error)}</pre> : null}
      <details className="r4-workflow-technical">
        <summary>Technical details</summary>
        <dl className="r4-workflow-execution-fields">
          <div><dt>Job ID</dt><dd>{execution.durableJobId}</dd></div>
          <div><dt>Source SHA-256</dt><dd><code>{execution.sourceSha256}</code></dd></div>
        </dl>
      </details>
    </div>
  );
}

function ExecutionSteps({ execution }: { execution: ExecutionProjection }): React.JSX.Element {
  return (
    <div className="r4-workflow-table-scroll" role="region" aria-label="Steps of the run" tabIndex={0}>
      <table className="r4-workflow-dag">
        <caption>Steps</caption>
        <thead><tr><th>Step</th><th>Status</th><th>Progress</th><th>Started</th><th>Finished</th><th>Error</th></tr></thead>
        <tbody>
          {execution.steps.map((step) => (
            <tr key={step.name} data-step-status={step.status}>
              <th scope="row">{step.name}</th><td>{workflowStatus(step.status)}</td><td>{workflowProgress(step.progress)}</td>
              <td>{workflowTime(step.startedAt, "not yet")}</td><td>{workflowTime(step.finishedAt, "not yet")}</td>
              <td>{workflowStepError(step.error)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function GrantNote(): React.JSX.Element {
  return (
    <p className="r4-workflow-grant-note">
      If you are not sure whether this run started, open it by its run ID or prepare a new run. This page never starts
      the same run twice.
    </p>
  );
}

export function WorkflowExecutionPanel({
  client,
  executionId,
  plan,
  outputArtifactFetch,
  outputsLink,
}: WorkflowExecutionPanelProps): React.JSX.Element {
  const state = useWorkflowExecution(client, executionId, plan);
  const busy = state.polling || state.deciding || state.artifactsBusy;
  const execution = state.execution;
  return (
    <section className="r4-workflow-execution" aria-labelledby="r4-workflow-execution-title" aria-busy={busy}>
      <h2 id="r4-workflow-execution-title">Run</h2>
      {state.polling ? <p role="status">Checking the status of the run…</p> : null}
      {execution ? <ExecutionStatus execution={execution} /> : null}
      <WorkflowErrorAlert error={state.error} context={{ action: "run", subject: executionId }} />
      {execution ? <ExecutionSteps execution={execution} /> : null}
      {execution ? (
        <WorkflowReviewGate
          gate={execution.reviewGate}
          executionId={executionId}
          deciding={state.deciding}
          sent={state.sentDecision}
          onDecision={state.decide}
        />
      ) : null}
      {plan?.grantId ? <GrantNote /> : null}
      <WorkflowResultsPanel
        results={state.results}
        busy={state.artifactsBusy}
        downloadNote={state.downloadNote}
        outputArtifactFetch={outputArtifactFetch}
        outputsLink={outputsLink}
      />
    </section>
  );
}
