import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { AppEnv } from "../../env";
import type { AuthSession } from "../../types";
import { diagnoseEmbedding, embeddingModelRef, loadModelServices } from "../client";
import type { EmbeddingReceipt, ModelServicesDiscovery } from "../client";
import { createFetchModelServicesTransport } from "../transport";
import type { ModelServicesErrorCode, ModelServicesFetchLike } from "../transport";
import type { ModelServiceRow } from "../types";

export type EmbeddingDiagnostic =
  | { kind: "running"; identity: string; rowKey: string }
  | { kind: "success"; identity: string; rowKey: string; receipt: EmbeddingReceipt }
  | { kind: "failure"; identity: string; rowKey: string; code: ModelServicesErrorCode };

interface DiscoveryState {
  identity: string;
  status: "loading" | "ready" | "error";
  result: ModelServicesDiscovery | null;
}

function identityOf(session: AuthSession): string {
  return JSON.stringify([session.user, session.project]);
}

function safeCode(error: unknown): ModelServicesErrorCode {
  return typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
    ? (error.code as ModelServicesErrorCode)
    : "network_error";
}

export interface UseModelServicesResult {
  loading: boolean;
  discovery: ModelServicesDiscovery | null;
  diagnostic: EmbeddingDiagnostic | null;
  reload(): void;
  runEmbeddingDiagnostic(row: ModelServiceRow, input: string): Promise<void>;
}

/** Every async write is bound to both project and user; cleanup aborts all reads/calls. */
export function useModelServices(env: AppEnv, session: AuthSession, fetchOverride?: ModelServicesFetchLike): UseModelServicesResult {
  const identity = identityOf(session);
  const identityRef = useRef(identity);
  identityRef.current = identity;
  const fetcher = fetchOverride ?? env.commandFetch;
  const transport = useMemo(() => createFetchModelServicesTransport(fetcher), [fetcher]);
  const [version, setVersion] = useState(0);
  const [state, setState] = useState<DiscoveryState>({ identity, status: "loading", result: null });
  const [diagnostic, setDiagnostic] = useState<EmbeddingDiagnostic | null>(null);
  const diagnosticVersion = useRef(0);
  const diagnosticController = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    diagnosticVersion.current += 1;
    diagnosticController.current?.abort();
    setDiagnostic(null);
    setState({ identity, status: "loading", result: null });
    void loadModelServices({ transport, projectId: session.project, signal: controller.signal })
      .then((result) => {
        if (active && identityRef.current === identity) setState({ identity, status: "ready", result });
      })
      .catch(() => {
        if (active && !controller.signal.aborted && identityRef.current === identity) {
          setState({ identity, status: "error", result: null });
        }
      });
    return () => {
      active = false;
      controller.abort();
      diagnosticVersion.current += 1;
      diagnosticController.current?.abort();
    };
  }, [identity, session.project, transport, version]);

  const runEmbeddingDiagnostic = useCallback(
    async (row: ModelServiceRow, input: string) => {
      const actionIdentity = identity;
      const actionVersion = diagnosticVersion.current + 1;
      diagnosticVersion.current = actionVersion;
      diagnosticController.current?.abort();
      const controller = new AbortController();
      diagnosticController.current = controller;
      setDiagnostic({ kind: "running", identity: actionIdentity, rowKey: row.key });
      const model = embeddingModelRef(row);
      try {
        if (model === null) throw new Error("invalid_request");
        const receipt = await diagnoseEmbedding({ transport, projectId: session.project, model, input, signal: controller.signal });
        if (diagnosticVersion.current === actionVersion && identityRef.current === actionIdentity) {
          setDiagnostic({ kind: "success", identity: actionIdentity, rowKey: row.key, receipt });
        }
      } catch (error) {
        const code = model === null ? "invalid_request" : safeCode(error);
        const current = diagnosticVersion.current === actionVersion && identityRef.current === actionIdentity;
        if (current && code !== "aborted" && !controller.signal.aborted) {
          setDiagnostic({ kind: "failure", identity: actionIdentity, rowKey: row.key, code });
        }
      }
    },
    [identity, session.project, transport],
  );

  const currentState = state.identity === identity ? state : { identity, status: "loading" as const, result: null };
  const currentDiagnostic = diagnostic?.identity === identity ? diagnostic : null;
  return {
    loading: currentState.status === "loading",
    discovery: currentState.result,
    diagnostic: currentDiagnostic,
    reload: () => setVersion((current) => current + 1),
    runEmbeddingDiagnostic,
  };
}
