import { useEffect, useRef, useState } from "react";

import {
  fetchOutputArtifact,
  OutputArtifactError,
  type FetchOutputArtifactOptions,
  type OutputArtifactErrorCode,
  type VerifiedOutputArtifact,
} from "../../files/output-artifact";
import type { OutputDownloadReference } from "../types";

export interface WorkflowOutputArtifactError {
  readonly code: OutputArtifactErrorCode | "fetch_failed" | "request_aborted";
  readonly message: string;
}

interface OutputArtifactState {
  readonly selected: OutputDownloadReference | null;
  readonly artifact: VerifiedOutputArtifact | null;
  readonly error: WorkflowOutputArtifactError | null;
  readonly loading: boolean;
}

interface ActiveRequest {
  readonly id: number;
  readonly controller: AbortController;
}

const EMPTY_STATE: OutputArtifactState = {
  selected: null,
  artifact: null,
  error: null,
  loading: false,
};

function outputError(reason: unknown): WorkflowOutputArtifactError {
  if (reason instanceof OutputArtifactError) return { code: reason.code, message: reason.message };
  if (reason instanceof Error) {
    const code = reason.name === "AbortError" ? "request_aborted" : "fetch_failed";
    return { code, message: reason.message };
  }
  return { code: "fetch_failed", message: "The output request failed without an Error detail" };
}

/** One ephemeral verified artifact; selecting another output fails closed immediately. */
export function useWorkflowOutputArtifact(
  outputFetch: FetchOutputArtifactOptions["fetch"],
  executionId: string,
  references: readonly OutputDownloadReference[],
) {
  const generation = useRef(0);
  const active = useRef<ActiveRequest | null>(null);
  const [state, setState] = useState<OutputArtifactState>(EMPTY_STATE);

  function cancelPending(): void {
    generation.current += 1;
    active.current?.controller.abort();
    active.current = null;
  }

  function select(reference: OutputDownloadReference): void {
    cancelPending();
    const controller = new AbortController();
    const id = generation.current;
    active.current = { id, controller };
    setState({ selected: reference, artifact: null, error: null, loading: true });
    const current = () => active.current?.id === id && !controller.signal.aborted;
    void fetchOutputArtifact(reference, { fetch: outputFetch, signal: controller.signal })
      .then((artifact) => {
        if (current()) setState({ selected: reference, artifact, error: null, loading: false });
      })
      .catch((reason: unknown) => {
        if (current()) setState({ selected: reference, artifact: null, error: outputError(reason), loading: false });
      });
  }

  useEffect(() => {
    cancelPending();
    setState(EMPTY_STATE);
    return cancelPending;
  }, [executionId, outputFetch, references]);

  return { ...state, select };
}
