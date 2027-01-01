import { useEffect, useRef, useState, type ReactElement } from "react";

import type { AppEnv } from "../env";
import type { AuthSession } from "../types";
import { ModelServiceDetail } from "./components/ModelServiceDetail";
import { ModelServiceMatrix } from "./components/ModelServiceMatrix";
import { ModelServiceReadFailures, ModelServiceSources, allReadsFailed } from "./components/ModelServiceSources";
import type { ModelServicesDiscovery } from "./client";
import { agentModelName, entryCount, problemSentence } from "./display";
import { useModelServices, type EmbeddingDiagnostic } from "./hooks/useModelServices";
import { revealDetail } from "./reveal";
import type { ModelServicesFetchLike } from "./transport";
import type { ModelServiceProblem, ModelServiceRow } from "./types";
import "./model-services.css";

export interface ModelServicesPageProps {
  env: AppEnv;
  session: AuthSession;
  /** Test/integration transport override; production uses env.commandFetch. */
  fetch?: ModelServicesFetchLike;
}

const SHOWN_PROBLEMS = 30;

/** Which model the agent uses, said at the top; and that this page does
 * not change it. Unknown is said as unknown, never guessed. */
function AgentModel({ rows }: Readonly<{ rows: readonly ModelServiceRow[] }>): ReactElement {
  const name = agentModelName(rows);
  return (
    <p className="r4-ms-agent">
      {name === null
        ? "Which model the agent uses is not known on this page; an open conversation shows its model."
        : <>The agent uses <strong>{name}</strong>.</>}
      {" "}The model cannot be changed from this page.
    </p>
  );
}

/** Entries the lists returned that could not be read completely, in words. */
function Problems({ problems }: Readonly<{ problems: readonly ModelServiceProblem[] }>): ReactElement | null {
  if (problems.length === 0) return null;
  const hidden = problems.length - SHOWN_PROBLEMS;
  return (
    <details className="r4-ms-problems">
      <summary>{entryCount(problems.length)} could not be read completely</summary>
      <ul>
        {problems.slice(0, SHOWN_PROBLEMS).map((problem, index) => (
          <li key={`${problem.source}-${problem.code}-${problem.row ?? "all"}-${index}`}>{problemSentence(problem)}</li>
        ))}
      </ul>
      {hidden > 0 ? <p>{entryCount(hidden)} more are not shown.</p> : null}
    </details>
  );
}

interface DiscoveryBodyProps {
  discovery: ModelServicesDiscovery;
  session: AuthSession;
  selectedKey: string | undefined;
  onSelect(key: string): void;
  diagnostic: EmbeddingDiagnostic | null;
  onRunEmbedding(row: ModelServiceRow, input: string): Promise<void>;
}

/** What the lists gave: the table, the chosen model's details beside or
 * under it, and where the lists came from. When no list was read there is
 * no table and no count: a failed read is not an empty project. */
function DiscoveryBody({ discovery, session, selectedKey, onSelect, diagnostic, onRunEmbedding }: Readonly<DiscoveryBodyProps>): ReactElement {
  const workspace = useRef<HTMLDivElement>(null);
  const [chosen, setChosen] = useState(0);
  // A model chosen in the one-column layout: its details are under the
  // table, so they are brought into view (the click is seen to do something).
  useEffect(() => {
    if (chosen > 0) revealDetail(workspace.current);
  }, [chosen]);
  if (allReadsFailed(discovery)) {
    return <><ModelServiceReadFailures discovery={discovery} /><ModelServiceSources discovery={discovery} /></>;
  }
  const rows = discovery.inventory.rows;
  const selectedRow = rows.find((row) => row.key === selectedKey) ?? rows[0];
  const select = (key: string): void => {
    onSelect(key);
    setChosen((count) => count + 1);
  };
  return (
    <>
      <ModelServiceReadFailures discovery={discovery} />
      <Problems problems={discovery.inventory.problems} />
      <div className="r4-ms-workspace" ref={workspace}>
        <ModelServiceMatrix rows={rows} selectedKey={selectedRow?.key} onSelect={select} />
        {selectedRow ? <ModelServiceDetail key={`${session.user}:${session.project}:${selectedRow.key}`} row={selectedRow} diagnostic={diagnostic} onRunEmbedding={onRunEmbedding} /> : null}
      </div>
      <ModelServiceSources discovery={discovery} />
    </>
  );
}

function ScopedModelServicesPage({ env, session, fetch: fetchOverride }: ModelServicesPageProps): ReactElement {
  const { loading, discovery, diagnostic, reload, runEmbeddingDiagnostic } = useModelServices(env, session, fetchOverride);
  const [selectedKey, setSelectedKey] = useState<string>();
  const readable = discovery !== null && !allReadsFailed(discovery);
  return (
    <div className="r4-model-services">
      <header className="r4-ms-heading">
        <div>
          <h1>Model Services</h1>
          <p>The models of project {session.project}: what each one can be used for, and why not where it cannot.</p>
          {readable ? <AgentModel rows={discovery.inventory.rows} /> : null}
        </div>
        <button type="button" className="r4-ms-refresh" disabled={loading} onClick={reload}>{loading ? "Reading the lists…" : "Refresh"}</button>
      </header>
      <div aria-live="polite" className="r4-ms-loading">{loading ? "Reading the model lists…" : null}</div>
      {!loading && discovery === null ? <p role="alert" className="r4-ms-error">The model lists could not be read. Press Refresh to try again.</p> : null}
      {discovery ? <DiscoveryBody discovery={discovery} session={session} selectedKey={selectedKey} onSelect={setSelectedKey} diagnostic={diagnostic} onRunEmbedding={runEmbeddingDiagnostic} /> : null}
      <footer className="r4-ms-footer">This page only reads lists: it changes no model and calls none, except when you press “Test embedding”. A model that is listed has not been tested and may still be down.</footer>
    </div>
  );
}

/** Auth integration seam: cookie identity/project comes from AuthSession, never storage. */
export function ModelServicesPage(props: ModelServicesPageProps): ReactElement {
  if (!props.session.project) {
    return <section className="r4-model-services"><h1>Model Services</h1><p role="status">Select a project to see its models.</p></section>;
  }
  return <ScopedModelServicesPage {...props} />;
}
