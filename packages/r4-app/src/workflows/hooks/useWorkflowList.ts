import { useCallback, useEffect, useState } from "react";

import type { WorkflowClient } from "../client";
import type { WorkflowListRow } from "../types";

/** Loading, failed, and loaded (empty or not) are different displays; none is shown as another. */
export type WorkflowListState =
  | { phase: "loading" }
  | { phase: "failed"; error: unknown }
  | { phase: "loaded"; rows: readonly WorkflowListRow[] };

/** One read of the workflows the user may run; `retry` reads again. No polling. */
export function useWorkflowList(client: Pick<WorkflowClient, "listWorkflows">): { state: WorkflowListState; retry(): void } {
  const [state, setState] = useState<WorkflowListState>({ phase: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setState({ phase: "loading" });
    client
      .listWorkflows({ signal: controller.signal })
      .then((rows) => {
        if (!controller.signal.aborted) setState({ phase: "loaded", rows });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setState({ phase: "failed", error });
      });
    return () => controller.abort();
  }, [client, attempt]);

  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  return { state, retry };
}
