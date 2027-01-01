import type { MouseEvent } from "react";

import type { FetchOutputArtifactOptions } from "../../files/output-artifact";
import { useWorkflowOutputArtifact } from "../hooks/useWorkflowOutputArtifact";
import type { ResultsProjection } from "../projection";
import type { DeclaredOutput, OutputDownloadReference } from "../types";
import { WorkflowOutputArtifact } from "./WorkflowOutputArtifact";
import { NONE, workflowJson, workflowStatus } from "./workflowDisplay";

const NO_DOWNLOADS: readonly OutputDownloadReference[] = [];

/** The address of the page that reviews one run's outputs, and how to go
 * there without a reload. */
export type OutputsLink = (executionId: string) => { href: string; open(): void };

export interface WorkflowResultsPanelProps {
  results: ResultsProjection | null;
  busy: boolean;
  downloadNote: string | null;
  outputArtifactFetch: FetchOutputArtifactOptions["fetch"];
  /** Absent: no link to the outputs is shown. */
  outputsLink?: OutputsLink;
}

/** A plain left click stays in the app; a modified one (new tab, new
 * window) is the browser's, on the real address. */
function plainClick(event: MouseEvent<HTMLAnchorElement>): boolean {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

/** A finished run leads to its outputs: the run's id goes with the link,
 * so it is not typed again on the Media review page. */
function ReviewOutputs({ executionId, outputsLink }: { executionId: string; outputsLink?: OutputsLink }): React.JSX.Element | null {
  if (!outputsLink) return null;
  const link = outputsLink(executionId);
  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!plainClick(event)) return;
    event.preventDefault();
    link.open();
  };
  return (
    <p className="r4-workflow-review-outputs">
      <a href={link.href} onClick={open}>Review the outputs of this run</a>
      {" "}on the Media review page: its files are listed there, and video or audio can be played.
    </p>
  );
}

function Provenance({ output }: { output: DeclaredOutput }): React.JSX.Element {
  const provenance = output.provenance;
  if (!provenance) return <p>This file has no recorded checksum, so it cannot be opened from this page.</p>;
  return (
    <dl className="r4-workflow-provenance">
      <div><dt>Written by</dt><dd>{provenance.sourceKind}</dd></div>
      <div><dt>Checksum</dt><dd>sha256: {provenance.sha256State}</dd></div>
      <div><dt>SHA-256</dt><dd><code>{provenance.sha256}</code></dd></div>
      <div><dt>Size</dt><dd>{provenance.size === null ? NONE : `${provenance.size} bytes`}</dd></div>
      <div><dt>Content type</dt><dd>{provenance.contentType ?? NONE}</dd></div>
    </dl>
  );
}

function DeclaredOutputs({ results }: { results: ResultsProjection }): React.JSX.Element {
  const declared = results.declaredOutputs;
  if (!declared) return <p>No list of output files was returned for this run.</p>;
  return (
    <div className="r4-workflow-declared-outputs">
      <h3>Output files</h3>
      {declared.outputs.length === 0 ? <p>This run has no output files.</p> : null}
      {declared.outputs.map((output) => (
        <article key={`${output.bucket}/${output.key}`}>
          <h4>{output.step}: <code>{output.key}</code></h4>
          <p>Folder: {output.bucket}</p>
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
    <div className="r4-workflow-downloads" aria-label="Outputs you can check">
      <h3>Check and open an output</h3>
      <p>Choose an output to fetch it and compare it with its checksum. A link to the file appears only after that check.</p>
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

/** A run without a final value says so in words, never as "null". */
function FinalResult({ value }: { value: unknown }): React.JSX.Element {
  if (value === null || value === undefined) return <p className="r4-workflow-final-result">Final result: none.</p>;
  return (
    <>
      <h3>Final result</h3>
      <pre className="r4-workflow-final-result">{workflowJson(value)}</pre>
    </>
  );
}

function ResultsContent({
  results,
  downloadNote,
  artifact,
  outputsLink,
}: {
  results: ResultsProjection;
  downloadNote: string | null;
  artifact: ReturnType<typeof useWorkflowOutputArtifact>;
  outputsLink?: OutputsLink;
}): React.JSX.Element {
  const outputs = results.declaredOutputs ? results.declaredOutputs.outputs : [];
  return (
    <section className="r4-workflow-results" aria-labelledby={`r4-workflow-results-${results.executionId}`}>
      <h2 id={`r4-workflow-results-${results.executionId}`}>Results of the run</h2>
      <p>Run {workflowStatus(results.executionStatus)} · workflow version {results.workflowVersion}</p>
      <h3>Results of each step</h3>
      {Object.entries(results.steps).map(([name, value]) => (
        <details key={name} open>
          <summary>{name}</summary>
          <pre>{workflowJson(value)}</pre>
        </details>
      ))}
      <FinalResult value={results.final} />
      <DeclaredOutputs results={results} />
      {outputs.length > 0 ? <ReviewOutputs executionId={results.executionId} outputsLink={outputsLink} /> : null}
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
  outputsLink,
}: WorkflowResultsPanelProps): React.JSX.Element | null {
  const available = !busy && results ? results.downloads : NO_DOWNLOADS;
  const executionId = results?.executionId ?? "";
  const artifact = useWorkflowOutputArtifact(outputArtifactFetch, executionId, available);
  if (busy) return <p className="r4-workflow-results-loading" role="status">Reading the results of the run…</p>;
  if (!results) return null;
  return <ResultsContent results={results} downloadNote={downloadNote} artifact={artifact} outputsLink={outputsLink} />;
}
