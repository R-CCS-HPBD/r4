import type { FetchOutputArtifactOptions } from "../../files/output-artifact";
import { useWorkflowOutputArtifact } from "../hooks/useWorkflowOutputArtifact";
import type { ResultsProjection } from "../projection";
import type { DeclaredOutput, OutputDownloadReference } from "../types";
import { WorkflowOutputArtifact } from "./WorkflowOutputArtifact";
import { workflowJson } from "./workflowDisplay";

const NO_DOWNLOADS: readonly OutputDownloadReference[] = [];

export interface WorkflowResultsPanelProps {
  results: ResultsProjection | null;
  busy: boolean;
  downloadNote: string | null;
  outputArtifactFetch: FetchOutputArtifactOptions["fetch"];
}

function Provenance({ output }: { output: DeclaredOutput }): React.JSX.Element {
  const provenance = output.provenance;
  if (!provenance) return <p>Provenance: not returned; sha256: unavailable; no download is allowed.</p>;
  return (
    <dl className="r4-workflow-provenance">
      <div><dt>Source kind</dt><dd>{provenance.sourceKind}</dd></div>
      <div><dt>Hash state</dt><dd>sha256: {provenance.sha256State}</dd></div>
      <div><dt>SHA-256</dt><dd><code>{provenance.sha256}</code></dd></div>
      <div><dt>Size</dt><dd>{provenance.size ?? "not returned"}</dd></div>
      <div><dt>Content type</dt><dd>{provenance.contentType ?? "not returned"}</dd></div>
    </dl>
  );
}

function DeclaredOutputs({ results }: { results: ResultsProjection }): React.JSX.Element {
  const declared = results.declaredOutputs;
  if (!declared) return <p>No declared outputs were returned.</p>;
  return (
    <div className="r4-workflow-declared-outputs">
      <h3>Declared outputs ({declared.outputsSource})</h3>
      {declared.outputs.length === 0 ? <p>The owner returned no declared outputs.</p> : null}
      {declared.outputs.map((output) => (
        <article key={`${output.bucket}/${output.key}`}>
          <h4>{output.step}: <code>{output.key}</code></h4>
          <p>Bucket: {output.bucket}</p>
          <Provenance output={output} />
        </article>
      ))}
    </div>
  );
}

function OutputChoices({
  downloads,
  selected,
  onSelect,
}: {
  downloads: readonly OutputDownloadReference[];
  selected: OutputDownloadReference | null;
  onSelect(reference: OutputDownloadReference): void;
}): React.JSX.Element | null {
  if (downloads.length === 0) return null;
  return (
    <div className="r4-workflow-downloads" aria-label="Owner-approved output choices">
      <h3>Owner-approved same-origin outputs</h3>
      <p>Select an output to fetch and verify its bytes. No original download link appears before verification.</p>
      <ul>
        {downloads.map((reference) => (
          <li key={`${reference.bucket}/${reference.key}`}>
            <button
              className="r4-workflow-output-select"
              type="button"
              aria-label={`Verify output ${reference.step}: ${reference.key}`}
              aria-pressed={selected === reference}
              onClick={() => onSelect(reference)}
            >
              Verify {reference.step}
            </button>{" "}
            <code>{reference.key}</code> · expected SHA-256 {reference.sha256}
          </li>
        ))}
      </ul>
    </div>
  );
}

function ResultsContent({
  results,
  downloadNote,
  artifact,
}: {
  results: ResultsProjection;
  downloadNote: string | null;
  artifact: ReturnType<typeof useWorkflowOutputArtifact>;
}): React.JSX.Element {
  const outputs = results.declaredOutputs ? results.declaredOutputs.outputs : [];
  return (
    <section className="r4-workflow-results" aria-labelledby={`r4-workflow-results-${results.executionId}`}>
      <h2 id={`r4-workflow-results-${results.executionId}`}>Results and declared outputs</h2>
      <p>Execution status: {results.executionStatus} · version {results.workflowVersion} · source <code>{results.sourceSha256}</code></p>
      <h3>Result steps</h3>
      {Object.entries(results.steps).map(([name, value]) => (
        <details key={name} open>
          <summary>{name}</summary>
          <pre>{workflowJson(value)}</pre>
        </details>
      ))}
      <h3>Final result</h3><pre>{workflowJson(results.final)}</pre>
      <DeclaredOutputs results={results} />
      {downloadNote ? <p className="r4-workflow-download-note">{downloadNote}</p> : null}
      <OutputChoices downloads={results.downloads} selected={artifact.selected} onSelect={artifact.select} />
      <WorkflowOutputArtifact state={artifact} outputs={outputs} />
    </section>
  );
}

/** Results strings and artifacts are data, never candidate URLs. */
export function WorkflowResultsPanel({
  results,
  busy,
  downloadNote,
  outputArtifactFetch,
}: WorkflowResultsPanelProps): React.JSX.Element | null {
  const available = !busy && results ? results.downloads : NO_DOWNLOADS;
  const executionId = results?.executionId ?? "";
  const artifact = useWorkflowOutputArtifact(outputArtifactFetch, executionId, available);
  if (busy) return <p className="r4-workflow-results-loading" role="status">Reading durable results and declared outputs…</p>;
  if (!results) return null;
  return <ResultsContent results={results} downloadNote={downloadNote} artifact={artifact} />;
}
