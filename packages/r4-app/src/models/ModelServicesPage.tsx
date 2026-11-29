import { useState, type ReactElement } from "react";

import type { AppEnv } from "../env";
import type { AuthSession } from "../types";
import { ModelServiceDetail } from "./components/ModelServiceDetail";
import { ModelServiceMatrix } from "./components/ModelServiceMatrix";
import { ModelServiceSources } from "./components/ModelServiceSources";
import { useModelServices } from "./hooks/useModelServices";
import type { ModelServicesFetchLike } from "./transport";
import "./model-services.css";

export interface ModelServicesPageProps {
  env: AppEnv;
  session: AuthSession;
  /** Test/integration transport override; production uses env.commandFetch. */
  fetch?: ModelServicesFetchLike;
}

function ScopedModelServicesPage({ env, session, fetch: fetchOverride }: ModelServicesPageProps): ReactElement {
  const { loading, discovery, diagnostic, reload, runEmbeddingDiagnostic } = useModelServices(env, session, fetchOverride);
  const [selectedKey, setSelectedKey] = useState<string>();
  const rows = discovery?.inventory.rows ?? [];
  const selectedRow = rows.find((row) => row.key === selectedKey) ?? rows[0];
  const problems = discovery?.inventory.problems ?? [];
  return (
    <div className="r4-model-services">
      <header className="r4-ms-heading">
        <div>
          <p className="r4-ms-eyebrow">Model Services · project {session.project}</p>
          <h1>Model service capabilities</h1>
          <p>Owner discovery/inventory, not execution evidence. Listed, advertised, or interface-available never means healthy.</p>
        </div>
        <button type="button" className="r4-ms-refresh" disabled={loading} onClick={reload}>{loading ? "Reading owners…" : "Refresh inventory"}</button>
      </header>
      <div aria-live="polite" className="r4-ms-loading">{loading ? "Reading model-service owner responses…" : null}</div>
      {!loading && discovery === null ? <p role="alert" className="r4-ms-error">The consolidated inventory could not be loaded. No model execution was attempted.</p> : null}
      {discovery ? (
        <>
          <ModelServiceSources discovery={discovery} />
          {problems.length ? (
            <details className="r4-ms-problems">
              <summary>{problems.length} safe inventory mapping notice(s)</summary>
              <ul>{problems.slice(0, 30).map((problem, index) => <li key={`${problem.source}-${problem.code}-${problem.row ?? "all"}-${index}`}>{problem.source} · {problem.code}{problem.row === null ? "" : ` · row ${problem.row}`}</li>)}</ul>
              {problems.length > 30 ? <p>{problems.length - 30} additional notice(s) are not displayed.</p> : null}
            </details>
          ) : null}
          <div className="r4-ms-workspace">
            <ModelServiceMatrix rows={rows} selectedKey={selectedRow?.key} onSelect={setSelectedKey} />
            {selectedRow ? <ModelServiceDetail key={`${session.user}:${session.project}:${selectedRow.key}`} row={selectedRow} diagnostic={diagnostic} onRunEmbedding={runEmbeddingDiagnostic} /> : null}
          </div>
        </>
      ) : null}
      <footer className="r4-ms-footer">No provider secrets, registry mutations, model selection changes, or external model calls are made by discovery. An embedding call occurs only after its explicit diagnostic action.</footer>
    </div>
  );
}

/** Auth integration seam: cookie identity/project comes from AuthSession, never storage. */
export function ModelServicesPage(props: ModelServicesPageProps): ReactElement {
  if (!props.session.project) {
    return <section className="r4-model-services"><h1>Model service capabilities</h1><p role="status">Select a project before reading project-scoped model services.</p></section>;
  }
  return <ScopedModelServicesPage {...props} />;
}
