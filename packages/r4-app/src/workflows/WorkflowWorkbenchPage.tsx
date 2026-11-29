import { useEffect, useMemo, useState, type FormEvent } from "react";

import type { AppEnv } from "../env";
import type { FetchOutputArtifactOptions } from "../files/output-artifact";
import type { AuthSession } from "../types";
import { createWorkflowClient } from "./client";
import { WorkflowDefinitionPanel } from "./components/WorkflowDefinitionPanel";
import { WorkflowErrorAlert } from "./components/WorkflowErrorAlert";
import { WorkflowExecutionPanel } from "./components/WorkflowExecutionPanel";
import { WorkflowPlanPanel } from "./components/WorkflowPlanPanel";
import { WorkflowSetupPanel } from "./components/WorkflowSetupPanel";
import { createWorkflowDraft, workflowPlanOptions, type WorkflowDraft } from "./components/workflowForm";
import { createFetchWorkflowTransport } from "./fetch-transport";
import { useWorkflowMutation } from "./hooks/useWorkflowMutation";
import type { BucketPair, PlanRunOptions, WorkflowCommit, WorkflowDefinition, WorkflowPlan, WorkflowTransport } from "./types";
import "./workflows.css";

export interface WorkflowWorkbenchPageProps {
  env: AppEnv;
  session: AuthSession;
  executionId?: string;
  /** Typed test seam only; production composes the same-origin fetch adapter. */
  transport?: WorkflowTransport;
  /** UI-only byte-fetch seam; production defaults to env.commandFetch. */
  outputArtifactFetch?: FetchOutputArtifactOptions["fetch"];
}

interface DescribedFixture {
  definition: WorkflowDefinition;
  buckets: readonly BucketPair[];
}

function ExecutionResync({ value, busy, onChange, onSubmit }: {
  value: string;
  busy: boolean;
  onChange(value: string): void;
  onSubmit(): void;
}): React.JSX.Element {
  function submit(event: FormEvent): void {
    event.preventDefault();
    onSubmit();
  }
  return (
    <form className="r4-workflow-resync" onSubmit={submit}>
      <label htmlFor="r4-workflow-execution-id">Read an existing execution ID (optional)</label>
      <div className="r4-workflow-inline-form">
        <input id="r4-workflow-execution-id" value={value} disabled={busy} onChange={(event) => onChange(event.target.value)} required />
        <button className="r4-workflow-resync-button" type="submit" disabled={busy || !value.trim()}>Read durable execution</button>
      </div>
      <small>No event stream, reconnect claim, arbitrary result URL, cancel, retry, replay, or reproduction is offered.</small>
    </form>
  );
}

function SessionBinding({ session }: { session: AuthSession }): React.JSX.Element {
  return (
    <dl className="r4-workflow-session-binding" aria-label="Verified workflow session binding">
      <div><dt>Project</dt><dd>{session.project}</dd></div>
      <div><dt>Principal</dt><dd>{session.user}</dd></div>
    </dl>
  );
}

function WorkflowWorkbenchSession({
  env,
  session,
  executionId,
  transport,
  outputArtifactFetch,
}: WorkflowWorkbenchPageProps): React.JSX.Element {
  const artifactFetch = outputArtifactFetch ?? (env.commandFetch as FetchOutputArtifactOptions["fetch"]);
  const client = useMemo(() => {
    const ownerTransport = transport ?? createFetchWorkflowTransport(env.commandFetch as typeof fetch);
    return createWorkflowClient({ transport: ownerTransport, projectId: session.project, principal: session.user });
  }, [env.commandFetch, session.project, session.user, transport]);
  const mutation = useWorkflowMutation();
  const [reference, setReference] = useState("");
  const [definition, setDefinition] = useState<WorkflowDefinition | null>(null);
  const [buckets, setBuckets] = useState<readonly BucketPair[]>([]);
  const [draft, setDraft] = useState<WorkflowDraft | null>(null);
  const [plan, setPlan] = useState<WorkflowPlan | null>(null);
  const [commit, setCommit] = useState<WorkflowCommit | null>(null);
  const [selectedExecutionId, setSelectedExecutionId] = useState(executionId ?? "");
  const [executionInput, setExecutionInput] = useState(executionId ?? "");
  const [error, setError] = useState<unknown>(null);
  const busy = mutation.pending !== null;

  useEffect(() => {
    const next = executionId ?? "";
    setSelectedExecutionId(next);
    setExecutionInput(next);
    setCommit(null);
  }, [executionId]);

  function clearDefinition(): void {
    setDefinition(null);
    setBuckets([]);
    setDraft(null);
    setPlan(null);
    setCommit(null);
    setSelectedExecutionId("");
    setExecutionInput("");
  }

  function changeReference(next: string): void {
    setReference(next);
    setError(null);
    clearDefinition();
  }

  async function describe(): Promise<void> {
    setError(null);
    const outcome = await mutation.run("describe", async (): Promise<DescribedFixture> => {
      const [described, owned] = await Promise.all([client.describe(reference), client.listBuckets()]);
      return { definition: described, buckets: owned };
    });
    if (!outcome.current) return;
    if (!outcome.ok) {
      setError(outcome.error);
      return;
    }
    setDefinition(outcome.value.definition);
    setBuckets(outcome.value.buckets);
    setDraft(createWorkflowDraft(outcome.value.definition));
    setPlan(null);
    setCommit(null);
  }

  async function createBucket(alias: string): Promise<void> {
    setError(null);
    const outcome = await mutation.run("create-bucket", () => client.createBucket(alias));
    if (!outcome.current) return;
    if (!outcome.ok) {
      setError(outcome.error);
      return;
    }
    const pair = outcome.value;
    setBuckets((current) => [...current.filter((bucket) => bucket.bucket !== pair.bucket), pair]);
    setDraft((current) => current ? { ...current, bucket: pair.bucket } : current);
  }

  async function createPlan(): Promise<void> {
    if (!definition || !draft) return;
    setError(null);
    let options: PlanRunOptions;
    try {
      options = workflowPlanOptions(definition, draft);
    } catch (reason) {
      setError(reason);
      return;
    }
    const outcome = await mutation.run("plan", () => client.plan(definition, options));
    if (!outcome.current) return;
    if (!outcome.ok) {
      setError(outcome.error);
      return;
    }
    setPlan(outcome.value);
    setCommit(null);
    setSelectedExecutionId("");
    setExecutionInput("");
  }

  async function commitPlan(): Promise<void> {
    if (!plan) return;
    setError(null);
    const outcome = await mutation.run("commit", () => client.commit(plan));
    if (!outcome.current) return;
    if (!outcome.ok) {
      setError(outcome.error);
      return;
    }
    setCommit(outcome.value);
    setSelectedExecutionId(outcome.value.executionId);
    setExecutionInput(outcome.value.executionId);
  }

  function newPlan(): void {
    setPlan(null);
    setCommit(null);
    setSelectedExecutionId("");
    setExecutionInput("");
    setError(null);
  }

  function resync(): void {
    const next = executionInput.trim();
    setExecutionInput(next);
    setSelectedExecutionId(next);
    setCommit((current) => current?.executionId === next ? current : null);
  }

  const matchingPlan = plan && commit?.executionId === selectedExecutionId ? plan : null;
  return (
    <main className="r4-workflow-workbench" data-pending={mutation.pending ?? "none"}>
      <SessionBinding session={session} />
      <WorkflowErrorAlert error={error} />
      <WorkflowDefinitionPanel reference={reference} definition={definition} busy={busy} onReferenceChange={changeReference} onDescribe={describe} />
      {definition && draft && !plan ? (
        <WorkflowSetupPanel definition={definition} buckets={buckets} draft={draft} busy={busy} onDraftChange={setDraft} onCreateBucket={createBucket} onPlan={createPlan} />
      ) : null}
      {plan && !commit ? <WorkflowPlanPanel plan={plan} busy={busy} onCommit={commitPlan} onNewPlan={newPlan} /> : null}
      <section className="r4-workflow-launch" aria-label="Execution lookup">
        <h2>Launch receipt or existing execution</h2>
        {commit ? <p role="status">Commit accepted: {commit.executionId} · durable job {commit.durableJobId} · status {commit.status}</p> : null}
        <ExecutionResync value={executionInput} busy={busy} onChange={setExecutionInput} onSubmit={resync} />
      </section>
      {selectedExecutionId ? (
        <WorkflowExecutionPanel
          key={selectedExecutionId}
          client={client}
          executionId={selectedExecutionId}
          plan={matchingPlan}
          outputArtifactFetch={artifactFetch}
        />
      ) : null}
    </main>
  );
}

/** Parent logout unmounts this page; the key also drops every principal/project-local value. */
export function WorkflowWorkbenchPage(props: WorkflowWorkbenchPageProps): React.JSX.Element {
  const binding = `${props.session.user}\u0000${props.session.project}`;
  return <WorkflowWorkbenchSession key={binding} {...props} />;
}
