import { useId } from "react";

import type { WorkflowDefinition } from "../types";
import type { SchemaEntry, WorkflowDraft } from "./workflowForm";
import { requiredWorkflowParameters, workflowSchemaEntries } from "./workflowForm";

export interface WorkflowParameterFieldsProps {
  definition: WorkflowDefinition;
  draft: WorkflowDraft;
  onChange(name: string, value: string): void;
  disabled: boolean;
}

function typeLabel(schema: SchemaEntry[1]): string {
  return typeof schema.type === "string" ? schema.type : "JSON";
}

function ParameterDescription({ schema }: { schema: SchemaEntry[1] }): React.JSX.Element | null {
  return typeof schema.description === "string" ? <small>{schema.description}</small> : null;
}

interface ParameterControlProps {
  entry: SchemaEntry;
  id: string;
  value: string;
  required: boolean;
  disabled: boolean;
  onChange(value: string): void;
}

function BooleanControl({ entry, id, value, required, disabled, onChange }: ParameterControlProps): React.JSX.Element {
  return (
    <select data-workflow-parameter={entry[0]} id={id} value={value} required={required} aria-required={required} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
      <option value="">Not specified</option>
      <option value="true">true</option>
      <option value="false">false</option>
    </select>
  );
}

function TextControl({ entry, id, value, required, disabled, onChange }: ParameterControlProps): React.JSX.Element {
  const json = typeLabel(entry[1]) === "JSON" || entry[1].type === "object" || entry[1].type === "array";
  if (json) {
    return (
      <textarea data-workflow-parameter={entry[0]} id={id} value={value} required={required} aria-required={required} disabled={disabled} rows={4} onChange={(event) => onChange(event.target.value)} />
    );
  }
  return (
    <input
      data-workflow-parameter={entry[0]}
      id={id}
      value={value}
      required={required}
      aria-required={required}
      disabled={disabled}
      inputMode={entry[1].type === "number" || entry[1].type === "integer" ? "decimal" : undefined}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

function ParameterField({ entry, value, required, disabled, onChange }: Omit<ParameterControlProps, "id">): React.JSX.Element {
  const id = useId();
  const [name, schema] = entry;
  const label = `${name} (${typeLabel(schema)})${required ? " — required by definition" : ""}`;
  return (
    <div className="r4-workflow-parameter">
      <label htmlFor={id}>{label}</label>
      <ParameterDescription schema={schema} />
      {schema.type === "boolean" ? (
        <BooleanControl entry={entry} id={id} value={value} required={required} disabled={disabled} onChange={onChange} />
      ) : (
        <TextControl entry={entry} id={id} value={value} required={required} disabled={disabled} onChange={onChange} />
      )}
    </div>
  );
}

/** Only schema-declared fields; additional JSON remains a separate explicit object. */
export function WorkflowParameterFields({ definition, draft, onChange, disabled }: WorkflowParameterFieldsProps): React.JSX.Element {
  const required = requiredWorkflowParameters(definition);
  const entries = workflowSchemaEntries(definition).filter(([name]) => name !== "bucket");
  return (
    <fieldset className="r4-workflow-parameters" disabled={disabled}>
      <legend>Definition parameters</legend>
      <p>The selected caller-owned bucket supplies the mandatory parameters.bucket value.</p>
      {entries.length === 0 ? <p>This definition declares no other parameter fields.</p> : null}
      {entries.map((entry) => (
        <div key={entry[0]} data-workflow-parameter-wrapper={entry[0]}>
          <ParameterField
            entry={entry}
            value={draft.values[entry[0]] ?? ""}
            required={required.has(entry[0])}
            disabled={disabled}
            onChange={(value) => onChange(entry[0], value)}
          />
        </div>
      ))}
    </fieldset>
  );
}
