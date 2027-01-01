import { useState, type FormEvent } from "react";

import type { BucketPair, WorkflowDefinition } from "../types";
import { WorkflowErrorAlert } from "./WorkflowErrorAlert";
import { WorkflowParameterFields } from "./WorkflowParameterFields";
import { useFocusOnAppear } from "./useFocusOnAppear";
import type { WorkflowDraft } from "./workflowForm";

export interface WorkflowSetupPanelProps {
  definition: WorkflowDefinition;
  buckets: readonly BucketPair[];
  draft: WorkflowDraft;
  busy: boolean;
  /** The error of the last folder or Prepare run step, shown beside its button. */
  error: unknown;
  errorAction: "folder" | "prepare";
  onDraftChange(draft: WorkflowDraft): void;
  onCreateBucket(alias: string): void;
  onPlan(): void;
}

function stop(event: FormEvent): void {
  event.preventDefault();
}

interface BucketCreatorProps {
  busy: boolean;
  onCreate(alias: string): void;
}

function BucketCreator({ busy, onCreate }: BucketCreatorProps): React.JSX.Element {
  const [alias, setAlias] = useState("");
  function submit(event: FormEvent): void {
    stop(event);
    onCreate(alias);
  }
  return (
    <form className="r4-workflow-bucket-create" onSubmit={submit}>
      <label htmlFor="r4-workflow-bucket-alias">Name for a new input folder</label>
      <div className="r4-workflow-inline-form">
        <input id="r4-workflow-bucket-alias" value={alias} disabled={busy} onChange={(event) => setAlias(event.target.value)} required />
        <button className="r4-workflow-create-bucket-button" type="submit" disabled={busy || !alias.trim()}>
          Create input folder
        </button>
      </div>
      <small>A results folder is created together with it.</small>
    </form>
  );
}

interface BucketSelectorProps {
  buckets: readonly BucketPair[];
  draft: WorkflowDraft;
  busy: boolean;
  onChange(bucket: string): void;
}

function BucketSelector({ buckets, draft, busy, onChange }: BucketSelectorProps): React.JSX.Element {
  const pair = buckets.find((candidate) => candidate.bucket === draft.bucket);
  return (
    <div className="r4-workflow-bucket-selector">
      <label htmlFor="r4-workflow-bucket">Input folder</label>
      <select id="r4-workflow-bucket" value={draft.bucket} disabled={busy} required onChange={(event) => onChange(event.target.value)}>
        <option value="">Choose an input folder</option>
        {buckets.map((bucket) => (
          <option key={bucket.bucket} value={bucket.bucket}>
            {bucket.bucket} ({bucket.kind})
          </option>
        ))}
      </select>
      <p id="r4-workflow-output-bucket" className="r4-workflow-output-pair">
        Results go to: {pair?.outputBucket ?? "choose an input folder to see its results folder"}
      </p>
      {buckets.length === 0 ? <p>You have no input folder yet. Create one below.</p> : null}
    </div>
  );
}

interface AdditionalEditorsProps {
  definition: WorkflowDefinition;
  draft: WorkflowDraft;
  busy: boolean;
  onChange(draft: WorkflowDraft): void;
}

function AdditionalEditors({ definition, draft, busy, onChange }: AdditionalEditorsProps): React.JSX.Element {
  const allowed = definition.parameterSchema.additionalProperties !== false;
  return (
    <fieldset className="r4-workflow-additional" disabled={busy}>
      <legend>More inputs (optional)</legend>
      {allowed ? (
        <>
          <label htmlFor="r4-workflow-additional-parameters">Other parameters (a JSON object)</label>
          <textarea
            id="r4-workflow-additional-parameters"
            value={draft.additionalJson}
            rows={5}
            spellCheck={false}
            onChange={(event) => onChange({ ...draft, additionalJson: event.target.value })}
          />
          <small>Sent exactly as written: a number stays a number and text stays text.</small>
        </>
      ) : (
        <p>This workflow takes no other parameters.</p>
      )}
      <label htmlFor="r4-workflow-input-files">Input files (a JSON list of paths in the input folder)</label>
      <textarea
        id="r4-workflow-input-files"
        value={draft.inputFilesJson}
        rows={3}
        placeholder='["raw/input.dat"]'
        spellCheck={false}
        onChange={(event) => onChange({ ...draft, inputFilesJson: event.target.value })}
      />
      <small>The paths are sent in this order. Nothing is uploaded from this computer.</small>
    </fieldset>
  );
}

export function WorkflowSetupPanel(props: WorkflowSetupPanelProps): React.JSX.Element {
  const { definition, buckets, draft, busy, error, errorAction, onDraftChange, onCreateBucket, onPlan } = props;
  // The Use or Find button that led here is disabled during the lookup and loses the focus.
  const heading = useFocusOnAppear<HTMLHeadingElement>();
  function plan(event: FormEvent): void {
    stop(event);
    onPlan();
  }
  function changeParameter(name: string, value: string): void {
    onDraftChange({ ...draft, values: { ...draft.values, [name]: value } });
  }
  return (
    <section className="r4-workflow-setup" aria-labelledby="r4-workflow-inputs-title">
      <h2 ref={heading} id="r4-workflow-inputs-title" tabIndex={-1}>Prepare run</h2>
      <BucketSelector buckets={buckets} draft={draft} busy={busy} onChange={(bucket) => onDraftChange({ ...draft, bucket })} />
      <BucketCreator busy={busy} onCreate={onCreateBucket} />
      <form className="r4-workflow-plan-form" onSubmit={plan}>
        <WorkflowParameterFields definition={definition} draft={draft} disabled={busy} onChange={changeParameter} />
        <AdditionalEditors definition={definition} draft={draft} busy={busy} onChange={onDraftChange} />
        <button className="r4-workflow-plan-button" type="submit" disabled={busy || !draft.bucket}>
          Prepare run
        </button>
        <small>Shows the plan of the run for you to check. Nothing runs yet.</small>
        <WorkflowErrorAlert error={error} context={{ action: errorAction }} />
      </form>
    </section>
  );
}
