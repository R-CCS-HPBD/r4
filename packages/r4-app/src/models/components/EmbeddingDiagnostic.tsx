import { useId, useState, type FormEvent, type ReactElement } from "react";

import type { EmbeddingDiagnostic as DiagnosticState } from "../hooks/useModelServices";
import { MAX_EMBEDDING_INPUT_CHARS } from "../transport";
import type { ModelServiceRow } from "../types";

const FAILURE_MESSAGES: Readonly<Record<string, string>> = {
  timeout: "The embedding request exceeded its time limit. No retry was attempted.",
  network_error: "The embedding owner could not be reached. This does not establish model health.",
  http_error: "The embedding owner refused the request. No owner error detail or credential is displayed.",
  invalid_json: "The embedding owner returned a non-JSON response.",
  response_too_large: "The embedding response exceeded the browser limit.",
  invalid_request: "Enter non-empty bounded text and select an embedding route.",
  invalid_embedding_response: "The owner response did not contain a valid, consistent numeric vector result.",
};

interface Props {
  row: ModelServiceRow;
  diagnostic: DiagnosticState | null;
  onRun(row: ModelServiceRow, input: string): Promise<void>;
}

export function EmbeddingDiagnostic({ row, diagnostic, onRun }: Readonly<Props>): ReactElement {
  const inputId = useId();
  const [input, setInput] = useState("Bounded embedding diagnostic");
  const current = diagnostic?.rowKey === row.key ? diagnostic : null;
  const running = current?.kind === "running";
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void onRun(row, input);
  };
  return (
    <form className="r4-ms-diagnostic" onSubmit={submit}>
      <h3>Embedding diagnostic</h3>
      <p>Uses the owner’s real <code>/gw/llm/v1/embeddings</code> route. This is not <code>/rag/retrieve</code>, chat, or a health check.</p>
      <label htmlFor={inputId}>Diagnostic text (up to {MAX_EMBEDDING_INPUT_CHARS} characters)</label>
      <textarea id={inputId} value={input} maxLength={MAX_EMBEDDING_INPUT_CHARS} required rows={3} disabled={running} onChange={(event) => setInput(event.target.value)} />
      <span className="r4-ms-muted">{input.length} / {MAX_EMBEDDING_INPUT_CHARS} characters</span>
      <button type="submit" className="r4-ms-primary" disabled={running || !input.trim()}>{running ? "Running diagnostic…" : "Run bounded embedding diagnostic"}</button>
      <div aria-live="polite" className="r4-ms-diagnostic-result">
        {current?.kind === "success" ? (
          <p className="r4-ms-receipt" data-testid="embedding-receipt">
            Owner accepted the request: <strong>{current.receipt.vectorCount} vector(s), {current.receipt.dimension} dimensions</strong>. Vector coordinates are not retained or displayed. Acceptance is not a health claim.
          </p>
        ) : null}
        {current?.kind === "failure" ? <p role="alert" className="r4-ms-error">{FAILURE_MESSAGES[current.code] ?? "The diagnostic failed safely without owner details."}</p> : null}
      </div>
    </form>
  );
}
