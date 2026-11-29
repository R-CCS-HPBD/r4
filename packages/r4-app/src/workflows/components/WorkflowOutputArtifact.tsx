import type { VerifiedOutputArtifact } from "../../files/output-artifact";
import type { useWorkflowOutputArtifact } from "../hooks/useWorkflowOutputArtifact";
import type { DeclaredOutput } from "../types";

type OutputArtifactState = ReturnType<typeof useWorkflowOutputArtifact>;

export interface WorkflowOutputArtifactProps {
  state: OutputArtifactState;
  outputs: readonly DeclaredOutput[];
}

function matchingOutput(outputs: readonly DeclaredOutput[], artifact: VerifiedOutputArtifact): DeclaredOutput | null {
  const reference = artifact.reference;
  return outputs.find((output) => output.bucket === reference.bucket && output.key === reference.key) ?? null;
}

function metadataValue(value: string | number | null | undefined): string | number {
  return value ?? "not returned";
}

function ArtifactMetadata({ artifact, output }: { artifact: VerifiedOutputArtifact; output: DeclaredOutput | null }) {
  const provenance = output?.provenance;
  const fields: readonly (readonly [string, string | number])[] = [
    ["Preview kind", artifact.preview.kind],
    ["Media type", metadataValue(artifact.preview.mediaType)],
    ["Actual size", `${artifact.size} bytes`],
    ["Actual SHA-256", artifact.sha256],
    ["Execution ID", artifact.reference.executionId],
    ["Step", artifact.reference.step],
    ["Bucket", artifact.reference.bucket],
    ["Object key", artifact.reference.key],
    ["Provenance source kind", metadataValue(provenance?.sourceKind)],
    ["Provenance hash state", metadataValue(provenance?.sha256State)],
    ["Declared SHA-256", metadataValue(provenance?.sha256)],
    ["Declared size", metadataValue(provenance?.size)],
    ["Declared content type", metadataValue(provenance?.contentType)],
  ];
  return (
    <dl className="r4-workflow-output-metadata" aria-label="Verified output metadata">
      {fields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>
  );
}

function VerifiedArtifact({ artifact, output }: { artifact: VerifiedOutputArtifact; output: DeclaredOutput | null }) {
  const preview = artifact.preview;
  return (
    <article className="r4-workflow-verified-output" aria-label={`Verified output ${artifact.reference.step}`}>
      <h3>SHA-256 verified output: {artifact.reference.step}</h3>
      <ArtifactMetadata artifact={artifact} output={output} />
      {preview.kind === "text" || preview.kind === "json" ? <pre>{preview.text}</pre> : null}
      {preview.kind === "unsupported_preview" ? (
        <p>No active preview for this media type ({preview.reason}); verified metadata only.</p>
      ) : null}
      <p>
        <a className="r4-workflow-output-direct-download" href={artifact.reference.url} download>
          Request the original {artifact.reference.step} download
        </a>
      </p>
      <small>
        This link starts a second same-origin GET to the owner. The owner must re-approve that download request;
        successful browser verification grants no access and establishes no execution provenance.
      </small>
    </article>
  );
}

export function WorkflowOutputArtifact({ state, outputs }: WorkflowOutputArtifactProps): React.JSX.Element | null {
  const { artifact, error, loading, selected } = state;
  if (!selected && !error && !artifact) return null;
  return (
    <section
      className="r4-workflow-output-artifact"
      aria-label="Verified workflow output"
      aria-busy={loading}
    >
      {loading && selected ? (
        <p role="status" aria-live="polite">Downloading and verifying SHA-256 for {selected.step}…</p>
      ) : null}
      {error ? (
        <div className="r4-workflow-output-error" role="alert" aria-label="Output artifact error">
          <strong>Output verification stopped; no preview or original download is available.</strong>
          <p>Code: <code>{error.code}</code></p>
          <p>{error.message}</p>
        </div>
      ) : null}
      {artifact ? <VerifiedArtifact artifact={artifact} output={matchingOutput(outputs, artifact)} /> : null}
    </section>
  );
}
