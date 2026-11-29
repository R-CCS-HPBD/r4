import { useState, type FormEvent } from "react";

import type { BucketPair, WorkflowDefinition } from "../types";
import { WorkflowParameterFields } from "./WorkflowParameterFields";
import type { WorkflowDraft } from "./workflowForm";

export interface WorkflowSetupPanelProps {
  definition: WorkflowDefinition;
  buckets: readonly BucketPair[];
  draft: WorkflowDraft;
  busy: boolean;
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
      <label htmlFor="r4-workflow-bucket-alias">New personal bucket alias</label>
      <div className="r4-workflow-inline-form">
        <input id="r4-workflow-bucket-alias" value={alias} disabled={busy} onChange={(event) => setAlias(event.target.value)} required />
        <button className="r4-workflow-create-bucket-button" type="submit" disabled={busy || !alias.trim()}>
          Create caller-owned bucket
        </button>
      </div>
      <small>UMRS returns and validates the exact bucket and mandatory -output pair.</small>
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
      <label htmlFor="r4-workflow-bucket">Caller-owned input bucket</label>
      <select id="r4-workflow-bucket" value={draft.bucket} disabled={busy} required onChange={(event) => onChange(event.target.value)}>
        <option value="">Select an owned bucket</option>
        {buckets.map((bucket) => (
          <option key={bucket.bucket} value={bucket.bucket}>
            {bucket.bucket} ({bucket.kind})
          </option>
        ))}
      </select>
      <p id="r4-workflow-output-bucket" className="r4-workflow-output-pair">
        Output pair: {pair?.outputBucket ?? "select a bucket to validate its -output pair"}
      </p>
      {buckets.length === 0 ? <p>No caller-owned personal or provisioned buckets were returned.</p> : null}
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
      <legend>Owner DTO inputs</legend>
      {allowed ? (
        <>
          <label htmlFor="r4-workflow-additional-parameters">Non-schema additional parameters (JSON object)</label>
          <textarea
            id="r4-workflow-additional-parameters"
            value={draft.additionalJson}
            rows={5}
            spellCheck={false}
            onChange={(event) => onChange({ ...draft, additionalJson: event.target.value })}
          />
          <small>Parsed as JSON only. Types and key order-sensitive arrays remain exact; no string-to-value coercion.</small>
        </>
      ) : (
        <p>This definition sets additionalProperties: false; no non-schema parameters are accepted here.</p>
      )}
      <label htmlFor="r4-workflow-input-files">Input files (optional JSON string array)</label>
      <textarea
        id="r4-workflow-input-files"
        value={draft.inputFilesJson}
        rows={3}
        placeholder='["raw/input.dat"]'
        spellCheck={false}
        onChange={(event) => onChange({ ...draft, inputFilesJson: event.target.value })}
      />
      <small>These exact ordered keys become the plan DTO input_files; no browser file fetch or upload occurs.</small>
    </fieldset>
  );
}

export function WorkflowSetupPanel(props: WorkflowSetupPanelProps): React.JSX.Element {
  const { definition, buckets, draft, busy, onDraftChange, onCreateBucket, onPlan } = props;
  function plan(event: FormEvent): void {
    stop(event);
    onPlan();
  }
  function changeParameter(name: string, value: string): void {
    onDraftChange({ ...draft, values: { ...draft.values, [name]: value } });
  }
  return (
    <section className="r4-workflow-setup" aria-labelledby="r4-workflow-inputs-title">
      <h2 id="r4-workflow-inputs-title">Inputs and plan-only preparation</h2>
      <BucketSelector buckets={buckets} draft={draft} busy={busy} onChange={(bucket) => onDraftChange({ ...draft, bucket })} />
      <BucketCreator busy={busy} onCreate={onCreateBucket} />
      <form className="r4-workflow-plan-form" onSubmit={plan}>
        <WorkflowParameterFields definition={definition} draft={draft} disabled={busy} onChange={changeParameter} />
        <AdditionalEditors definition={definition} draft={draft} busy={busy} onChange={onDraftChange} />
        <button className="r4-workflow-plan-button" type="submit" disabled={busy || !draft.bucket}>
          Create plan only — do not execute
        </button>
      </form>
    </section>
  );
}
