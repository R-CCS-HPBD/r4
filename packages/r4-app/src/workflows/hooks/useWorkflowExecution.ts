import { useEffect, useRef, useState } from "react";

import type { WorkflowClient } from "../client";
import { outputDownloadReferences } from "../downloads";
import { projectExecution, projectResults, type ExecutionProjection, type ResultsProjection } from "../projection";
import type { OutputDownloadReference, WorkflowExecution, WorkflowPlan, WorkflowResults } from "../types";
import { WorkflowPollLimit } from "../types";

const MAX_POLLS = 30;
const POLL_INTERVAL_MS = 2_000;
const REQUEST_TIMEOUT_MS = 30_000;

type WorkflowApiClient = WorkflowClient;

interface DownloadOutcome {
  downloads: readonly OutputDownloadReference[];
  error: unknown;
  note: string | null;
}

function downloadsFor(results: WorkflowResults, declared: Parameters<typeof projectResults>[1], plan: WorkflowPlan | null): DownloadOutcome {
  if (!declared) return { downloads: [], error: null, note: "This run returned no list of output files, so no file can be opened here." };
  if (!plan) {
    return {
      downloads: [],
      error: null,
      note: "These files can be checked and downloaded here only during the page visit that started the run.",
    };
  }
  try {
    return {
      downloads: outputDownloadReferences(declared, { executionId: results.executionId, outputBucket: plan.outputBucket }),
      error: null,
      note: null,
    };
  } catch (error) {
    return { downloads: [], error, note: "Not every output file is in the run's own output folder, so no file can be opened here." };
  }
}

async function readArtifacts(client: WorkflowApiClient, executionId: string, plan: WorkflowPlan | null) {
  const [results, declared] = await Promise.all([client.results(executionId), client.declaredOutputs(executionId)]);
  const download = downloadsFor(results, declared, plan);
  return { projection: projectResults(results, declared, download.downloads), error: download.error, note: download.note };
}

/** Bounded durable reads. Abort or identity change invalidates every late response. */
export function useWorkflowExecution(client: WorkflowApiClient, executionId: string, plan: WorkflowPlan | null) {
  const mounted = useRef(false);
  const [execution, setExecution] = useState<ExecutionProjection | null>(null);
  const [results, setResults] = useState<ResultsProjection | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [downloadNote, setDownloadNote] = useState<string | null>(null);
  const [polling, setPolling] = useState(false);
  const [deciding, setDeciding] = useState(false);
  const [sentDecision, setSentDecision] = useState<{ step: string; approved: boolean } | null>(null);
  const [artifactsBusy, setArtifactsBusy] = useState(false);
  const [pollRevision, setPollRevision] = useState(0);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!executionId) return;
    const controller = new AbortController();
    let active = true;
    const update = (raw: WorkflowExecution) => {
      if (active && !controller.signal.aborted) setExecution(projectExecution(raw));
    };
    setPolling(true);
    setError(null);
    void client
      .poll(executionId, {
        signal: controller.signal,
        maxPolls: MAX_POLLS,
        intervalMs: POLL_INTERVAL_MS,
        requestTimeoutMs: REQUEST_TIMEOUT_MS,
        stopOnReviewGate: true,
        onUpdate: update,
      })
      .then(update)
      .catch((reason: unknown) => {
        if (!active || controller.signal.aborted) return;
        if (reason instanceof WorkflowPollLimit) update(reason.lastExecution);
        setError(reason);
      })
      .finally(() => {
        if (active) setPolling(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [client, executionId, pollRevision]);

  const terminalId = execution?.statusIsTerminal ? execution.executionId : null;
  const terminalStatus = execution?.status ?? null;
  useEffect(() => {
    if (!terminalId) {
      setResults(null);
      setDownloadNote(null);
      return;
    }
    let active = true;
    setArtifactsBusy(true);
    setError(null);
    void readArtifacts(client, terminalId, plan)
      .then((artifact) => {
        if (!active) return;
        setResults(artifact.projection);
        setError(artifact.error);
        setDownloadNote(artifact.note);
      })
      .catch((reason: unknown) => {
        if (active) setError(reason);
      })
      .finally(() => {
        if (active) setArtifactsBusy(false);
      });
    return () => {
      active = false;
    };
  }, [client, terminalId, terminalStatus, plan]);

  async function decide(step: string, approved: boolean, comment: string): Promise<void> {
    if (!executionId) return;
    setDeciding(true);
    setError(null);
    try {
      const raw = await client.decideGate(executionId, step, { approved, comment });
      if (!mounted.current) return;
      setExecution(projectExecution(raw));
      setSentDecision({ step, approved });
      if (approved) setPollRevision((revision) => revision + 1);
    } catch (reason) {
      if (mounted.current) setError(reason);
    } finally {
      if (mounted.current) setDeciding(false);
    }
  }

  return { execution, results, error, downloadNote, polling, deciding, sentDecision, artifactsBusy, decide };
}
