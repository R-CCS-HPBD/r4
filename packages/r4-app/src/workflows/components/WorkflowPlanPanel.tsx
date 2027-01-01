import { projectPlan, type PlanProjection } from "../projection";
import type { CommitCapability, WorkflowPlan } from "../types";
import { useFocusOnAppear } from "./useFocusOnAppear";
import { WorkflowErrorAlert } from "./WorkflowErrorAlert";
import { workflowIsoTime, workflowJson, workflowScalar, workflowSeconds, workflowYesNo } from "./workflowDisplay";

export interface WorkflowPlanPanelProps {
  plan: WorkflowPlan;
  busy: boolean;
  /** The error of the last Start run, shown beside the button. */
  error: unknown;
  onCommit(): void;
  onNewPlan(): void;
}

function PlanBinding({ plan }: { plan: PlanProjection }): React.JSX.Element {
  return (
    <dl className="r4-workflow-plan-binding r4-workflow-review-grid">
      <div><dt>Workflow</dt><dd>{plan.ref}</dd></div>
      <div><dt>Project</dt><dd>{plan.projectId}</dd></div>
      <div><dt>Started by</dt><dd>{plan.userId}</dd></div>
      <div><dt>Input folder</dt><dd>{plan.bucket}</dd></div>
      <div><dt>Results folder</dt><dd>{plan.outputBucket}</dd></div>
      <div><dt>Plan is valid until</dt><dd>{workflowIsoTime(plan.expiresAt)}</dd></div>
    </dl>
  );
}

function PlanInputFiles({ files }: { files: PlanProjection["inputFiles"] }): React.JSX.Element {
  if (files === null) return <p className="r4-workflow-plan-input-files">None</p>;
  return <pre className="r4-workflow-plan-input-files">{workflowJson(files)}</pre>;
}

function PlanInputs({ plan }: { plan: PlanProjection }): React.JSX.Element {
  return (
    <div className="r4-workflow-plan-inputs">
      <h3>Parameters</h3>
      <pre className="r4-workflow-plan-parameters">{workflowJson(plan.parameters)}</pre>
      <h3>Input files</h3>
      <PlanInputFiles files={plan.inputFiles} />
    </div>
  );
}

function PlanPlacement({ plan }: { plan: PlanProjection }): React.JSX.Element {
  return (
    <dl className="r4-workflow-plan-placement r4-workflow-review-grid">
      <div><dt>Runs on</dt><dd>{plan.lane}</dd></div>
      <div><dt>Partition</dt><dd>{workflowScalar(plan.partition)}</dd></div>
      <div><dt>Account</dt><dd>{workflowScalar(plan.account)}</dd></div>
    </dl>
  );
}

function PlanResources({ plan }: { plan: PlanProjection }): React.JSX.Element {
  return (
    <dl className="r4-workflow-plan-resources r4-workflow-review-grid">
      <div><dt>Steps that use a GPU</dt><dd>{plan.gpuSteps}</dd></div>
      <div><dt>Time limit</dt><dd>{workflowSeconds(plan.maxWallSeconds)}</dd></div>
      <div><dt>GPU hours limit</dt><dd>{plan.maxGpuHours}</dd></div>
    </dl>
  );
}

function PlanSteps({ plan }: { plan: PlanProjection }): React.JSX.Element {
  return (
    <div className="r4-workflow-table-scroll" role="region" aria-label="Steps of the run" tabIndex={0}>
      <table className="r4-workflow-plan-steps">
        <caption>Steps of the run</caption>
        <thead><tr><th>Step</th><th>Runs on</th><th>Waits for approval</th><th>Uses a GPU</th><th>GPUs</th><th>Time per attempt</th><th>Attempts</th><th>Time limit</th></tr></thead>
        <tbody>
          {plan.steps.map((step) => (
            <tr key={step.name}>
              <th scope="row">{step.name}</th><td>{step.lane}</td><td>{workflowYesNo(step.gate)}</td><td>{workflowYesNo(step.gpu)}</td>
              <td>{step.gpus}</td><td>{workflowSeconds(step.attemptSeconds)}</td><td>{step.attempts}</td><td>{workflowSeconds(step.maxWallSeconds)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const CANNOT_START: Record<Exclude<CommitCapability, { kind: "commit" }>["code"], string> = {
  requires_signed_intent:
    "This run uses your own account on the computer and needs your signature, which the browser cannot give. Start it from the R4 terminal. Nothing was submitted.",
  ungated_local_lane: "This run would execute outside a sandbox, so it cannot be started from the browser. Nothing was submitted.",
  unsupported_lane: "This run uses a place to run that the browser cannot start. Nothing was submitted.",
};

function capabilitySentence(capability: CommitCapability, plan: PlanProjection): string {
  if (capability.kind === "degraded") return CANNOT_START[capability.code];
  return `Start run submits ${plan.ref} as a job on ${plan.lane} for project ${plan.projectId}. This page cannot stop a run once it has started.`;
}

/** The wire values behind the sentence, for whoever needs to quote them. */
function CapabilityDetails({ capability }: { capability: CommitCapability }): React.JSX.Element {
  return (
    <details className="r4-workflow-technical">
      <summary>Technical details</summary>
      <p>Admission: {capability.code}</p>
      <p>{capability.message}</p>
      <p>Plan: {capability.planId} · user_account: {String(capability.userAccount)}</p>
      {capability.kind === "commit" ? <p>Covering grant: {capability.grantId ?? "none; ordinary manual admission"}</p> : null}
      {"action" in capability ? <p>Action: {capability.action}. Use the R4 terminal for signed intent; do not enter HPC secrets here.</p> : null}
      <p>Production user HPC acceptance is not claimed. Site-specific HPC support is not claimed.</p>
    </details>
  );
}

function CapabilityNotice({ plan }: { plan: PlanProjection }): React.JSX.Element {
  const capability = plan.capability;
  return (
    <section className="r4-workflow-capability" data-capability={capability.kind} aria-label="Starting this run">
      <h3>{capability.kind === "commit" ? "Ready to start" : "This run cannot be started from the browser"}</h3>
      <p className="r4-workflow-capability-sentence">{capabilitySentence(capability, plan)}</p>
      <CapabilityDetails capability={capability} />
    </section>
  );
}

function PlanTechnicalDetails({ plan }: { plan: PlanProjection }): React.JSX.Element {
  return (
    <details className="r4-workflow-technical">
      <summary>Technical details of the plan</summary>
      <dl className="r4-workflow-review-grid">
        <div><dt>Plan ID</dt><dd>{plan.planId}</dd></div>
        <div><dt>Plan digest</dt><dd><code>{plan.digest}</code></dd></div>
        <div><dt>Source SHA-256</dt><dd><code>{plan.sourceSha256}</code></dd></div>
        <div><dt>Expires at</dt><dd>{plan.expiresAt}</dd></div>
      </dl>
    </details>
  );
}

/** The user's check of this plan is the only path to Start run, and Start run sends exactly this plan. */
export function WorkflowPlanPanel({ plan, busy, error, onCommit, onNewPlan }: WorkflowPlanPanelProps): React.JSX.Element {
  const projection = projectPlan(plan);
  // Prepare run, which led here, is gone with its form: the plan takes the focus.
  const heading = useFocusOnAppear<HTMLHeadingElement>();
  return (
    <section className="r4-workflow-plan-review" aria-labelledby="r4-workflow-plan-title">
      <h2 ref={heading} id="r4-workflow-plan-title" tabIndex={-1}>Check the plan of the run</h2>
      <p>Nothing is running yet. Check the plan, then start the run or go back to change the inputs.</p>
      <PlanBinding plan={projection} />
      <PlanInputs plan={projection} />
      <h3>Where it runs</h3><PlanPlacement plan={projection} />
      <h3>Limits</h3><PlanResources plan={projection} />
      <PlanSteps plan={projection} />
      <PlanTechnicalDetails plan={projection} />
      <CapabilityNotice plan={projection} />
      <div className="r4-workflow-plan-actions">
        {projection.capability.kind === "commit" ? (
          <button className="r4-workflow-commit-button r4-workflow-primary" type="button" disabled={busy} onClick={onCommit}>
            Start run
          </button>
        ) : null}
        <button className="r4-workflow-new-plan-button" type="button" disabled={busy} onClick={onNewPlan}>
          Discard and edit inputs
        </button>
      </div>
      <WorkflowErrorAlert error={error} context={{ action: "start" }} />
    </section>
  );
}
