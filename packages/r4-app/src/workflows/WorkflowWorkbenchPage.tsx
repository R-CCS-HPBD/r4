import { useEffect, useMemo, useState, type FormEvent } from "react";

import type { AppEnv } from "../env";
import type { FetchOutputArtifactOptions } from "../files/output-artifact";
import type { AuthSession } from "../types";
import { createWorkflowClient } from "./client";
import { WorkflowDefinitionPanel } from "./components/WorkflowDefinitionPanel";
import { WorkflowExecutionPanel } from "./components/WorkflowExecutionPanel";
import type { OutputsLink } from "./components/WorkflowResultsPanel";
import { WorkflowPlanPanel } from "./components/WorkflowPlanPanel";
import { WorkflowSetupPanel } from "./components/WorkflowSetupPanel";
import { createWorkflowDraft, workflowPlanOptions, type WorkflowDraft } from "./components/workflowForm";
import { createFetchWorkflowTransport } from "./fetch-transport";
import { useWorkflowList } from "./hooks/useWorkflowList";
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
  /** Where a finished run's outputs are reviewed (the app's Media review
   * page); absent, no link is shown. */
  outputsLink?: OutputsLink;
}

interface DescribedFixture {
  definition: WorkflowDefinition;
  buckets: readonly BucketPair[];
}

/** The last failed step and where it happened, so the message sits beside its control. */
interface StepError {
  action: "find" | "folder" | "prepare" | "start";
  error: unknown;
}

function errorAt(failure: StepError | null, ...actions: StepError["action"][]): unknown {
  return failure && actions.includes(failure.action) ? failure.error : null;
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
      <label htmlFor="r4-workflow-execution-id">Run ID</label>
      <div className="r4-workflow-inline-form">
        <input id="r4-workflow-execution-id" value={value} disabled={busy} autoComplete="off" spellCheck={false} onChange={(event) => onChange(event.target.value)} required />
        <button className="r4-workflow-resync-button" type="submit" disabled={busy || !value.trim()}>Open run</button>
      </div>
      <small>Shows the status and the results of a run. This page cannot stop or repeat a run.</small>
      <details className="r4-workflow-technical">
        <summary>Technical details</summary>
        <p>No event stream, reconnect claim, arbitrary result URL, cancel, retry, replay, or reproduction is offered.</p>
      </details>
    </form>
  );
}

function SessionBinding({ session }: { session: AuthSession }): React.JSX.Element {
  return (
    <dl className="r4-workflow-session-binding" aria-label="Project and account">
      <div><dt>Project</dt><dd>{session.project}</dd></div>
      <div><dt>Signed in as</dt><dd>{session.user}</dd></div>
    </dl>
  );
}

function PageHead({ session }: { session: AuthSession }): React.JSX.Element {
  return (
    <header className="r4-workflow-head">
      <h1>Workflows</h1>
      <p>Pick a workflow, prepare a run and check its plan, then start it. Nothing runs until you press Start run.</p>
      <SessionBinding session={session} />
    </header>
  );
}

/** A page opened on a run shows that run first; otherwise the task is to pick a workflow. */
function PageOrder({ runFirst, prepare, run }: {
  runFirst: boolean;
  prepare: React.JSX.Element;
  run: React.JSX.Element;
}): React.JSX.Element {
  return runFirst ? <>{run}{prepare}</> : <>{prepare}{run}</>;
}

function RunStarted({ commit }: { commit: WorkflowCommit }): React.JSX.Element {
  return (
    <p className="r4-workflow-run-started" role="status">
      {commit.existingRun ? "This run had already started" : "Run started"}: {commit.executionId}. Its status is shown below.
    </p>
  );
}

function WorkflowWorkbenchSession({
  env,
  session,
  executionId,
  transport,
  outputArtifactFetch,
  outputsLink,
}: WorkflowWorkbenchPageProps): React.JSX.Element {
  const artifactFetch = outputArtifactFetch ?? (env.commandFetch as FetchOutputArtifactOptions["fetch"]);
  const client = useMemo(() => {
    const ownerTransport = transport ?? createFetchWorkflowTransport(env.commandFetch as typeof fetch);
    return createWorkflowClient({ transport: ownerTransport, projectId: session.project, principal: session.user });
  }, [env.commandFetch, session.project, session.user, transport]);
  const mutation = useWorkflowMutation();
  const list = useWorkflowList(client);
  const [reference, setReference] = useState("");
  const [definition, setDefinition] = useState<WorkflowDefinition | null>(null);
  const [buckets, setBuckets] = useState<readonly BucketPair[]>([]);
  const [draft, setDraft] = useState<WorkflowDraft | null>(null);
  const [plan, setPlan] = useState<WorkflowPlan | null>(null);
  const [commit, setCommit] = useState<WorkflowCommit | null>(null);
  const [selectedExecutionId, setSelectedExecutionId] = useState(executionId ?? "");
  const [executionInput, setExecutionInput] = useState(executionId ?? "");
  const [opened, setOpened] = useState(0);
  const [failure, setFailure] = useState<StepError | null>(null);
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
    setFailure(null);
    clearDefinition();
  }

  async function describe(wanted = reference): Promise<void> {
    setFailure(null);
    const outcome = await mutation.run("describe", async (): Promise<DescribedFixture> => {
      const [described, owned] = await Promise.all([client.describe(wanted), client.listBuckets()]);
      return { definition: described, buckets: owned };
    });
    if (!outcome.current) return;
    if (!outcome.ok) {
      setFailure({ action: "find", error: outcome.error });
      return;
    }
    setDefinition(outcome.value.definition);
    setBuckets(outcome.value.buckets);
    setDraft(createWorkflowDraft(outcome.value.definition));
    setPlan(null);
    setCommit(null);
  }

  /** A workflow chosen from the list fills the field and is looked up at once. */
  function choose(next: string): void {
    changeReference(next);
    void describe(next);
  }

  async function createBucket(alias: string): Promise<void> {
    setFailure(null);
    const outcome = await mutation.run("create-bucket", () => client.createBucket(alias));
    if (!outcome.current) return;
    if (!outcome.ok) {
      setFailure({ action: "folder", error: outcome.error });
      return;
    }
    const pair = outcome.value;
    setBuckets((current) => [...current.filter((bucket) => bucket.bucket !== pair.bucket), pair]);
    setDraft((current) => current ? { ...current, bucket: pair.bucket } : current);
  }

  async function createPlan(): Promise<void> {
    if (!definition || !draft) return;
    setFailure(null);
    let options: PlanRunOptions;
    try {
      options = workflowPlanOptions(definition, draft);
    } catch (reason) {
      setFailure({ action: "prepare", error: reason });
      return;
    }
    const outcome = await mutation.run("plan", () => client.plan(definition, options));
    if (!outcome.current) return;
    if (!outcome.ok) {
      setFailure({ action: "prepare", error: outcome.error });
      return;
    }
    setPlan(outcome.value);
    setCommit(null);
    setSelectedExecutionId("");
    setExecutionInput("");
  }

  async function commitPlan(): Promise<void> {
    if (!plan) return;
    setFailure(null);
    const outcome = await mutation.run("commit", () => client.commit(plan));
    if (!outcome.current) return;
    if (!outcome.ok) {
      setFailure({ action: "start", error: outcome.error });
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
    setFailure(null);
  }

  /** Open run always reads the run again, also when its ID is already shown. */
  function resync(): void {
    const next = executionInput.trim();
    setExecutionInput(next);
    setSelectedExecutionId(next);
    setOpened((count) => count + 1);
    setCommit((current) => current?.executionId === next ? current : null);
  }

  const matchingPlan = plan && commit?.executionId === selectedExecutionId ? plan : null;
  const prepare = (
    <>
      <WorkflowDefinitionPanel
        reference={reference}
        definition={definition}
        busy={busy}
        list={list.state}
        error={errorAt(failure, "find")}
        onReferenceChange={changeReference}
        onDescribe={() => void describe()}
        onChoose={choose}
        onRetryList={list.retry}
      />
      {definition && draft && !plan ? (
        <WorkflowSetupPanel
          definition={definition}
          buckets={buckets}
          draft={draft}
          busy={busy}
          error={errorAt(failure, "folder", "prepare")}
          errorAction={failure?.action === "folder" ? "folder" : "prepare"}
          onDraftChange={setDraft}
          onCreateBucket={createBucket}
          onPlan={createPlan}
        />
      ) : null}
      {plan && !commit ? (
        <WorkflowPlanPanel plan={plan} busy={busy} error={errorAt(failure, "start")} onCommit={commitPlan} onNewPlan={newPlan} />
      ) : null}
    </>
  );
  const run = (
    <>
      <section className="r4-workflow-launch" aria-label="Open a run">
        <h2>Open a run</h2>
        {commit ? <RunStarted commit={commit} /> : null}
        <ExecutionResync value={executionInput} busy={busy} onChange={setExecutionInput} onSubmit={resync} />
      </section>
      {selectedExecutionId ? (
        <WorkflowExecutionPanel
          key={`${selectedExecutionId}\u0000${opened}`}
          client={client}
          executionId={selectedExecutionId}
          plan={matchingPlan}
          outputArtifactFetch={artifactFetch}
          outputsLink={outputsLink}
        />
      ) : null}
    </>
  );
  return (
    <main className="r4-workflow-workbench" data-pending={mutation.pending ?? "none"}>
      <PageHead session={session} />
      <PageOrder runFirst={Boolean(executionId)} prepare={prepare} run={run} />
    </main>
  );
}

/** Parent logout unmounts this page; the key also drops every principal/project-local value. */
export function WorkflowWorkbenchPage(props: WorkflowWorkbenchPageProps): React.JSX.Element {
  const binding = `${props.session.user}\u0000${props.session.project}`;
  return <WorkflowWorkbenchSession key={binding} {...props} />;
}
