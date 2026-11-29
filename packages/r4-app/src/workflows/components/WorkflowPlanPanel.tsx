import { projectPlan, type PlanProjection } from "../projection";
import type { CommitCapability, WorkflowPlan } from "../types";
import { workflowJson, workflowScalar } from "./workflowDisplay";

export interface WorkflowPlanPanelProps {
  plan: WorkflowPlan;
  busy: boolean;
  onCommit(): void;
  onNewPlan(): void;
}

function PlanBinding({ plan }: { plan: PlanProjection }): React.JSX.Element {
  return (
    <dl className="r4-workflow-plan-binding r4-workflow-review-grid">
      <div><dt>Definition (immutable name@version)</dt><dd>{plan.ref}</dd></div>
      <div><dt>Source SHA-256</dt><dd><code>{plan.sourceSha256}</code></dd></div>
      <div><dt>Plan ID</dt><dd>{plan.planId}</dd></div>
      <div><dt>Plan digest</dt><dd><code>{plan.digest}</code></dd></div>
      <div><dt>Expires at</dt><dd>{plan.expiresAt}</dd></div>
      <div><dt>Project</dt><dd>{plan.projectId}</dd></div>
      <div><dt>Principal</dt><dd>{plan.userId}</dd></div>
      <div><dt>Caller-owned input bucket</dt><dd>{plan.bucket}</dd></div>
      <div><dt>Mandatory output bucket pair</dt><dd>{plan.outputBucket}</dd></div>
    </dl>
  );
}

function PlanInputs({ plan }: { plan: PlanProjection }): React.JSX.Element {
  return (
    <div className="r4-workflow-plan-inputs">
      <h3>Signed parameters</h3>
      <pre className="r4-workflow-plan-parameters">{workflowJson(plan.parameters)}</pre>
      <h3>Signed input_files</h3>
      <pre className="r4-workflow-plan-input-files">{workflowJson(plan.inputFiles)}</pre>
    </div>
  );
}

function PlanPlacement({ plan }: { plan: PlanProjection }): React.JSX.Element {
  return (
    <dl className="r4-workflow-plan-placement r4-workflow-review-grid">
      <div><dt>Lane</dt><dd>{plan.lane}</dd></div>
      <div><dt>Partition</dt><dd>{workflowScalar(plan.partition)}</dd></div>
      <div><dt>Account</dt><dd>{workflowScalar(plan.account)}</dd></div>
    </dl>
  );
}

function PlanResources({ plan }: { plan: PlanProjection }): React.JSX.Element {
  return (
    <dl className="r4-workflow-plan-resources r4-workflow-review-grid">
      <div><dt>GPU steps</dt><dd>{plan.gpuSteps}</dd></div>
      <div><dt>Maximum wall seconds</dt><dd>{plan.maxWallSeconds}</dd></div>
      <div><dt>Maximum GPU hours</dt><dd>{plan.maxGpuHours}</dd></div>
    </dl>
  );
}

function PlanSteps({ plan }: { plan: PlanProjection }): React.JSX.Element {
  return (
    <div className="r4-workflow-table-scroll">
      <table className="r4-workflow-plan-steps">
        <caption>Immutable per-step placement and resource limits</caption>
        <thead><tr><th>Name</th><th>Lane</th><th>Gate</th><th>GPU</th><th>GPUs</th><th>Attempt seconds</th><th>Attempts</th><th>Max wall seconds</th></tr></thead>
        <tbody>
          {plan.steps.map((step) => (
            <tr key={step.name}>
              <th scope="row">{step.name}</th><td>{step.lane}</td><td>{String(step.gate)}</td><td>{String(step.gpu)}</td>
              <td>{step.gpus}</td><td>{step.attemptSeconds}</td><td>{step.attempts}</td><td>{step.maxWallSeconds}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CapabilityNotice({ capability }: { capability: CommitCapability }): React.JSX.Element {
  return (
    <section className="r4-workflow-capability" data-capability={capability.kind} aria-label="Commit capability">
      <h3>Admission: {capability.code}</h3>
      <p>{capability.message}</p>
      <p>Plan: {capability.planId} · user_account: {String(capability.userAccount)}</p>
      {capability.kind === "commit" ? <p>Covering grant: {capability.grantId ?? "none; ordinary manual admission"}</p> : null}
      {"action" in capability ? <p>Action: {capability.action}. Use the R4 terminal for signed intent; do not enter HPC secrets here.</p> : null}
      <p>Production user HPC acceptance is not claimed. Site-specific HPC support is not claimed.</p>
    </section>
  );
}

/** Human review is the only path to the commit button. */
export function WorkflowPlanPanel({ plan, busy, onCommit, onNewPlan }: WorkflowPlanPanelProps): React.JSX.Element {
  const projection = projectPlan(plan);
  return (
    <section className="r4-workflow-plan-review" aria-labelledby="r4-workflow-plan-title">
      <h2 id="r4-workflow-plan-title">Review exact immutable plan</h2>
      <p>No execution has been created. Commit is enabled only for an owner-admitted browser capability.</p>
      <PlanBinding plan={projection} />
      <PlanInputs plan={projection} />
      <h3>Placement</h3><PlanPlacement plan={projection} />
      <h3>Resources</h3><PlanResources plan={projection} />
      <PlanSteps plan={projection} />
      <CapabilityNotice capability={projection.capability} />
      <div className="r4-workflow-plan-actions">
        {projection.capability.kind === "commit" ? (
          <button className="r4-workflow-commit-button" type="button" disabled={busy} onClick={onCommit}>
            Commit exact signed plan once
          </button>
        ) : null}
        <button className="r4-workflow-new-plan-button" type="button" disabled={busy} onClick={onNewPlan}>
          Discard plan and edit inputs
        </button>
      </div>
    </section>
  );
}
