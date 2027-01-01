import { useId, useState, type FormEvent, type ReactElement } from "react";

import type { EmbeddingDiagnostic as DiagnosticState } from "../hooks/useModelServices";
import { MAX_EMBEDDING_INPUT_CHARS } from "../transport";
import type { ModelServiceRow } from "../types";

/** One plain sentence and a next step that exists on this page; the
 * server's own words are never shown. */
const FAILURE_MESSAGES: Readonly<Record<string, string>> = {
  timeout: "The model did not answer in time. Press “Test embedding” to try again.",
  network_error: "The model could not be reached. Press “Test embedding” to try again; one failure does not mean the model is down.",
  http_error: "The server refused the test. Press Refresh above, then try again; if it keeps failing, tell the project's administrator.",
  invalid_json: "The model's answer could not be read. Press “Test embedding” to try again.",
  response_too_large: "The model's answer was too large to read in the browser. Try a shorter text.",
  invalid_request: "Enter some text to test with.",
  invalid_embedding_response: "The model's answer was not a usable embedding. Press “Test embedding” to try again.",
};
const UNKNOWN_FAILURE = "The test failed. Press “Test embedding” to try again.";

interface Props {
  row: ModelServiceRow;
  diagnostic: DiagnosticState | null;
  onRun(row: ModelServiceRow, input: string): Promise<void>;
}

function vectors(count: number): string {
  return count === 1 ? "1 vector" : `${count} vectors`;
}

function TestResult({ current }: Readonly<{ current: DiagnosticState | null }>): ReactElement | null {
  if (current?.kind === "success") {
    return (
      <p className="r4-ms-receipt" data-testid="embedding-receipt">
        The model answered: <strong>{vectors(current.receipt.vectorCount)}, {current.receipt.dimension} dimensions</strong>. The numbers themselves are not shown or kept. One answer does not prove the model is healthy.
      </p>
    );
  }
  if (current?.kind === "failure") {
    return <p role="alert" className="r4-ms-error">{FAILURE_MESSAGES[current.code] ?? UNKNOWN_FAILURE}</p>;
  }
  return null;
}

export function EmbeddingDiagnostic({ row, diagnostic, onRun }: Readonly<Props>): ReactElement {
  const inputId = useId();
  const [input, setInput] = useState("A short sentence to test the embedding model.");
  const current = diagnostic?.rowKey === row.key ? diagnostic : null;
  const running = current?.kind === "running";
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void onRun(row, input);
  };
  return (
    <form className="r4-ms-diagnostic" onSubmit={submit}>
      <h3>Test embedding</h3>
      <p>Sends the text below to this embedding model once and reports the size of its answer.</p>
      <label htmlFor={inputId}>Text to send (up to {MAX_EMBEDDING_INPUT_CHARS} characters)</label>
      <textarea id={inputId} value={input} maxLength={MAX_EMBEDDING_INPUT_CHARS} required rows={3} disabled={running} onChange={(event) => setInput(event.target.value)} />
      <span className="r4-ms-muted">{input.length} / {MAX_EMBEDDING_INPUT_CHARS} characters</span>
      <button type="submit" className="r4-ms-primary" disabled={running || !input.trim()}>{running ? "Testing…" : "Test embedding"}</button>
      <div aria-live="polite" className="r4-ms-diagnostic-result">
        <TestResult current={current} />
      </div>
    </form>
  );
}
