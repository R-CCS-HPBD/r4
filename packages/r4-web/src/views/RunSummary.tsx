/**
 * The plan and the start of a run, in words (D-73 Run pane).
 *
 * Every line is read from the server's answer; a field the answer does not
 * carry is left out, never guessed. The answer itself stays available below
 * the words.
 */

import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Time } from "../components/Status";
import type { WorkflowCommitResult, WorkflowPlan } from "../companion/workflowRuns";

export const RUN_STARTED_ID = "workflow-run-started";
export const PLAN_HEADING_ID = "workflow-plan-heading";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function amount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/** 7200 -> "2 h", 5400 -> "1 h 30 min", 45 -> "45 s". */
export function formatDuration(seconds: number): string {
  const whole = Math.round(seconds);
  const parts = [
    [Math.floor(whole / 3600), "h"],
    [Math.floor((whole % 3600) / 60), "min"],
    [whole % 60, "s"],
  ].filter(([count]) => (count as number) > 0).map(([count, unit]) => `${count} ${unit}`);
  return parts.length > 0 ? parts.join(" ") : "0 s";
}

export interface PlanStep {
  name: string;
  needsApproval: boolean;
}

/** The plan's steps by the name the server gives them. */
export function planSteps(plan: WorkflowPlan): PlanStep[] {
  if (!Array.isArray(plan.steps)) return [];
  return plan.steps.filter(isRecord)
    .map((step) => ({ name: text(step.name) || text(step.id), needsApproval: step.gate === true }))
    .filter((step) => step.name);
}

/** "name version" as the plan states them; the typed name when it states none. */
export function planTitle(plan: WorkflowPlan, typedName = ""): string {
  const name = text(plan.workflow_name) || typedName.trim();
  return [name, text(plan.version)].filter(Boolean).join(" ");
}

function whereItRuns(plan: WorkflowPlan): string {
  const lane = text(plan.lane) || text(plan.venue);
  const partition = text(plan.partition);
  return lane && partition ? `${lane} (partition ${partition})` : lane;
}

export interface PlanLimit {
  label: string;
  value: string;
}

/** Wall time, GPU hours and where the run goes: only what the plan carries. */
export function planLimits(plan: WorkflowPlan): PlanLimit[] {
  const limits: PlanLimit[] = [];
  const wall = amount(plan.max_wall_seconds);
  if (wall !== null) limits.push({ label: "Wall time, at most", value: formatDuration(wall) });
  const gpu = amount(plan.max_gpu_hours);
  if (gpu !== null) limits.push({ label: "GPU hours, at most", value: String(gpu) });
  const where = whereItRuns(plan);
  if (where) limits.push({ label: "Runs on", value: where });
  return limits;
}

function ApprovalSentence({ steps }: { steps: PlanStep[] }) {
  const gated = steps.filter((step) => step.needsApproval).map((step) => step.name);
  if (gated.length === 0) return null;
  const plural = gated.length === 1 ? "step" : "steps";
  return (
    <p data-testid="plan-approval">
      <strong>Needs approval:</strong> the run waits for an approval at {plural}{" "}
      <code>{gated.join(", ")}</code> before it goes on.
    </p>
  );
}

function PlanExpiry({ plan }: { plan: WorkflowPlan }) {
  const expires = text(plan.expires_at);
  if (!expires) return null;
  return (
    <p>
      <strong>Plan expires:</strong> <Time value={expires} />.
      After that, request a new plan.
    </p>
  );
}

function StepList({ steps }: { steps: PlanStep[] }) {
  if (steps.length === 0) return null;
  return (
    <>
      <p>{steps.length === 1 ? "1 step:" : `${steps.length} steps, in this order:`}</p>
      <ol className="r4-steps">
        {steps.map((step, index) => <li key={`${step.name}-${index}`}>{step.name}</li>)}
      </ol>
    </>
  );
}

function LimitList({ limits }: { limits: PlanLimit[] }) {
  if (limits.length === 0) return null;
  return (
    <>
      <h4>Limits</h4>
      <dl className="r4-facts">
        {limits.map((limit) => (
          <div key={limit.label}><dt>{limit.label}</dt><dd>{limit.value}</dd></div>
        ))}
      </dl>
    </>
  );
}

/** The server's answer, kept but out of the way of the words above it. */
export function ServerAnswer({ testId, value }: { testId: string; value: unknown }) {
  return (
    <details className="r4-details">
      <summary>Server answer (JSON)</summary>
      <pre data-testid={testId} className="r4-json">{JSON.stringify(value, null, 2)}</pre>
    </details>
  );
}

export function PlanSummary({ plan, typedName, children }: {
  plan: WorkflowPlan;
  typedName?: string;
  children?: ReactNode;
}) {
  const steps = planSteps(plan);
  const title = planTitle(plan, typedName);
  return (
    <section className="r4-result" aria-labelledby={PLAN_HEADING_ID} data-testid="workflow-plan-summary">
      <h3 id={PLAN_HEADING_ID} tabIndex={-1}>Review plan</h3>
      <p>Nothing has started yet. This is what the server would run.</p>
      <h4>What will run</h4>
      {title ? <p>Workflow <strong>{title}</strong></p> : null}
      <StepList steps={steps} />
      {children}
      <LimitList limits={planLimits(plan)} />
      <ApprovalSentence steps={steps} />
      <PlanExpiry plan={plan} />
      <ServerAnswer testId="workflow-plan" value={plan} />
    </section>
  );
}

function CommitFacts({ result }: { result: WorkflowCommitResult }) {
  const facts = [
    { label: "Run id", value: text(result.execution_id) },
    { label: "Job id", value: text(result.durable_job_id) },
  ].filter((fact) => fact.value);
  if (facts.length === 0) return null;
  return (
    <dl className="r4-facts">
      {facts.map((fact) => (
        <div key={fact.label}><dt>{fact.label}</dt><dd><code>{fact.value}</code></dd></div>
      ))}
    </dl>
  );
}

function commitHeadline(result: WorkflowCommitResult): string {
  if (!text(result.execution_id)) return "The server answered without a run id";
  return result.existing_run === true ? "This run already existed" : "Run started";
}

export function CommitSummary({ result, reviewExecutionId, onOpenRun, children }: {
  result: WorkflowCommitResult;
  /** The one run whose outputs can be reviewed; null for a split selection. */
  reviewExecutionId: string | null;
  onOpenRun?: (executionId: string) => void;
  children?: ReactNode;
}) {
  return (
    <section className="r4-result" aria-labelledby={RUN_STARTED_ID} data-testid="workflow-commit-summary">
      <h3 id={RUN_STARTED_ID} role="status" tabIndex={-1}>{commitHeadline(result)}</h3>
      {result.existing_run === true ? (
        <p>The same plan was started before; no second run was created.</p>
      ) : null}
      <CommitFacts result={result} />
      {children}
      <p className="r4-actions">
        {reviewExecutionId && onOpenRun ? (
          <button type="button" className="r4-action" onClick={() => onOpenRun(reviewExecutionId)}>
            Review outputs
          </button>
        ) : null}
        <Link to="/jobs" className="r4-action">Follow it in Jobs</Link>
      </p>
      <ServerAnswer testId="workflow-commit-result" value={result} />
    </section>
  );
}
