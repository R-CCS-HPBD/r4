/** What a workflow takes, as its package declares it (Run pane). */

import type { WorkflowCatalogEntry } from "../companion/workflowCatalog";
import { defaultText, type WorkflowInputField } from "../companion/workflowInputs";

export type CatalogStatus = "loading" | "ready" | "failed";

export interface WorkflowCatalogState {
  status: CatalogStatus;
  entries: WorkflowCatalogEntry[];
}

export const WORKFLOW_NAMES_LIST_ID = "workflow-names";
export const WORKFLOW_VERSIONS_LIST_ID = "workflow-versions";

const CATALOG_NOTES: Record<CatalogStatus, string> = {
  loading: "Loading the workflow list…",
  failed: "Workflow list unavailable; type the name.",
  ready: "Pick a workflow from the list, or type its name.",
};

/** One line under the name field: loading, failed, empty and loaded differ. */
export function WorkflowCatalogNote({ catalog }: { catalog: WorkflowCatalogState }) {
  const empty = catalog.status === "ready" && catalog.entries.length === 0;
  return (
    <p id="workflow-name-note" className="r4-muted" role={catalog.status === "failed" ? "status" : undefined}>
      {empty ? "No workflow is registered for you yet; type a name if you know one." : CATALOG_NOTES[catalog.status]}
    </p>
  );
}

export function WorkflowNameOptions({ catalog }: { catalog: WorkflowCatalogState }) {
  return (
    <datalist id={WORKFLOW_NAMES_LIST_ID}>
      {catalog.entries.map((entry) => (
        <option key={entry.name} value={entry.name}>{entry.description}</option>
      ))}
    </datalist>
  );
}

export function WorkflowVersionOptions({ catalog, name }: {
  catalog: WorkflowCatalogState;
  name: string;
}) {
  const entry = catalog.entries.find((candidate) => candidate.name === name.trim());
  return (
    <datalist id={WORKFLOW_VERSIONS_LIST_ID}>
      {(entry?.versions ?? []).map((version) => <option key={version} value={version} />)}
    </datalist>
  );
}

function InputRow({ field }: { field: WorkflowInputField }) {
  return (
    <tr>
      <td><code>{field.name}</code></td>
      <td>{field.type}</td>
      <td>{field.required ? "required" : "optional"}</td>
      <td>{field.description}</td>
      <td>{defaultText(field) ? <code>{defaultText(field)}</code> : null}</td>
    </tr>
  );
}

export const TEMPLATE_ERROR_ID = "workflow-template-error";

export function WorkflowInputList({ fields, description, fillError = "", onFill }: {
  fields: WorkflowInputField[];
  description: string;
  /** Why Fill template changed nothing; shown at the button, where the user is. */
  fillError?: string;
  onFill: () => void;
}) {
  return (
    <section className="r4-result" aria-labelledby="workflow-inputs-heading" data-testid="workflow-inputs">
      <h3 id="workflow-inputs-heading">Inputs this workflow takes</h3>
      {description ? <p>{description}</p> : null}
      {fields.length === 0 ? (
        <p className="r4-muted">This workflow declares no inputs.</p>
      ) : (
        <>
          <div className="r4-table-wrap">
            <table className="r4-table">
              <thead>
                <tr><th>Name</th><th>Type</th><th>Needed</th><th>What it is</th><th>Default</th></tr>
              </thead>
              <tbody>
                {fields.map((field) => <InputRow key={field.name} field={field} />)}
              </tbody>
            </table>
          </div>
          <button
            type="button"
            className="r4-action"
            onClick={onFill}
            aria-describedby={fillError ? TEMPLATE_ERROR_ID : undefined}
          >
            Fill template
          </button>
          <span className="r4-muted"> Adds these names to Input parameters; what you typed is kept.</span>
          {fillError ? (
            <p id={TEMPLATE_ERROR_ID} role="alert" className="r4-field-error">{fillError}</p>
          ) : null}
        </>
      )}
    </section>
  );
}
