import type { FormEvent } from "react";

import type { WorkflowDefinition } from "../types";

export interface WorkflowDefinitionPanelProps {
  reference: string;
  definition: WorkflowDefinition | null;
  busy: boolean;
  onReferenceChange(reference: string): void;
  onDescribe(): void;
}

function DefinitionReceipt({ definition }: { definition: WorkflowDefinition }): React.JSX.Element {
  return (
    <div className="r4-workflow-definition-receipt">
      <h2>Immutable definition</h2>
      <dl className="r4-workflow-definition-fields">
        <div><dt>Definition</dt><dd>{definition.ref.name}@{definition.ref.version}</dd></div>
        <div><dt>Source SHA-256</dt><dd><code>{definition.sourceSha256}</code></dd></div>
        <div><dt>Description</dt><dd>{definition.description || "No description returned"}</dd></div>
      </dl>
      <ol className="r4-workflow-definition-steps" aria-label="Definition DAG steps">
        {definition.steps.map((step) => (
          <li key={step.name}>
            <strong>{step.name}</strong> · gate: {String(step.gate)} · depends on: {step.dependsOn.join(", ") || "none"}
          </li>
        ))}
      </ol>
    </div>
  );
}

export function WorkflowDefinitionPanel(props: WorkflowDefinitionPanelProps): React.JSX.Element {
  const { reference, definition, busy, onReferenceChange, onDescribe } = props;
  function submit(event: FormEvent): void {
    event.preventDefault();
    onDescribe();
  }
  return (
    <section className="r4-workflow-definition" aria-labelledby="r4-workflow-definition-title">
      <h1 id="r4-workflow-definition-title">Workflow Workbench</h1>
      <p>Describe an immutable version, review its exact signed plan, then explicitly commit. Planning never creates a run.</p>
      <form className="r4-workflow-describe" onSubmit={submit}>
        <label htmlFor="r4-workflow-ref">Immutable workflow reference (name@version)</label>
        <div className="r4-workflow-inline-form">
          <input
            id="r4-workflow-ref"
            value={reference}
            placeholder="workflow-name@1.0.0"
            disabled={busy}
            required
            onChange={(event) => onReferenceChange(event.target.value)}
          />
          <button className="r4-workflow-describe-button" type="submit" disabled={busy || !reference.trim()}>
            Describe and discover buckets
          </button>
        </div>
      </form>
      {definition ? <DefinitionReceipt definition={definition} /> : null}
    </section>
  );
}
