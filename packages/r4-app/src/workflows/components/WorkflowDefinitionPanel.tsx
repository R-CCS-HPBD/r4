import { useEffect, useRef, type FormEvent } from "react";

import type { WorkflowListState } from "../hooks/useWorkflowList";
import type { WorkflowDefinition } from "../types";
import { WorkflowErrorAlert } from "./WorkflowErrorAlert";
import { WorkflowPicker } from "./WorkflowPicker";
import { workflowYesNo } from "./workflowDisplay";

export interface WorkflowDefinitionPanelProps {
  reference: string;
  definition: WorkflowDefinition | null;
  busy: boolean;
  list: WorkflowListState;
  /** The error of the last Find workflow, shown under the field. */
  error: unknown;
  onReferenceChange(reference: string): void;
  onDescribe(): void;
  onChoose(reference: string): void;
  onRetryList(): void;
}

const HINT_ID = "r4-workflow-ref-hint";
const ERROR_ID = "r4-workflow-ref-error";

function DefinitionReceipt({ definition }: { definition: WorkflowDefinition }): React.JSX.Element {
  return (
    <div className="r4-workflow-definition-receipt" role="status">
      <h3>Workflow {definition.ref.name}, version {definition.ref.version}</h3>
      <p className="r4-workflow-definition-description">{definition.description || "This workflow has no description."}</p>
      <h4>Steps</h4>
      <ol className="r4-workflow-definition-steps" aria-label="Steps of the workflow">
        {definition.steps.map((step) => (
          <li key={step.name}>
            <strong>{step.name}</strong> · waits for your approval: {workflowYesNo(step.gate)} · runs after:{" "}
            {step.dependsOn.join(", ") || "nothing"}
          </li>
        ))}
      </ol>
      <details className="r4-workflow-technical">
        <summary>Technical details</summary>
        <dl className="r4-workflow-definition-fields">
          <div><dt>Workflow reference</dt><dd>{definition.ref.name}@{definition.ref.version}</dd></div>
          <div><dt>Source SHA-256</dt><dd><code>{definition.sourceSha256}</code></dd></div>
        </dl>
      </details>
    </div>
  );
}

/** A failed Find leaves the text in the field and gives the field the focus back. */
function useRefocusOnError(error: unknown, busy: boolean): React.RefObject<HTMLInputElement | null> {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (error !== null && error !== undefined && !busy) input.current?.focus();
  }, [error, busy]);
  return input;
}

export function WorkflowDefinitionPanel(props: WorkflowDefinitionPanelProps): React.JSX.Element {
  const { reference, definition, busy, error, onReferenceChange, onDescribe } = props;
  const failed = error !== null && error !== undefined;
  const input = useRefocusOnError(error, busy);
  function submit(event: FormEvent): void {
    event.preventDefault();
    onDescribe();
  }
  return (
    <section className="r4-workflow-definition" aria-labelledby="r4-workflow-definition-title">
      <h2 id="r4-workflow-definition-title">Pick a workflow</h2>
      <WorkflowPicker list={props.list} selected={reference} busy={busy} onRetry={props.onRetryList} onChoose={props.onChoose} />
      <form className="r4-workflow-describe" onSubmit={submit}>
        <label htmlFor="r4-workflow-ref">Workflow (name@version)</label>
        <div className="r4-workflow-inline-form">
          <input
            ref={input}
            id="r4-workflow-ref"
            value={reference}
            disabled={busy}
            required
            autoComplete="off"
            spellCheck={false}
            aria-invalid={failed}
            aria-describedby={failed ? `${ERROR_ID} ${HINT_ID}` : HINT_ID}
            onChange={(event) => onReferenceChange(event.target.value)}
          />
          <button className="r4-workflow-describe-button" type="submit" disabled={busy || !reference.trim()}>
            Find workflow
          </button>
        </div>
        <small id={HINT_ID}>Pick a workflow from the list above, or type one as name@version, for example fit@1.0.0.</small>
        <WorkflowErrorAlert id={ERROR_ID} error={error} context={{ action: "find", subject: reference }} takeFocus={false} />
      </form>
      {definition ? <DefinitionReceipt definition={definition} /> : null}
    </section>
  );
}
