import { useEffect, useState } from "react";
import { describeFailure, httpFailure, type Failure } from "../companion/format";
import { gatewayFetch } from "../companion/gateway";
import { useSelectedProject } from "./useSelectedProject";

/** Read JSON from the gateway; an error status is thrown with its number. */
export async function gatewayJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await gatewayFetch(path, { signal });
  if (!response.ok) throw await httpFailure(response);
  return (await response.json()) as T;
}

export interface Load<T> {
  /** `null` while the answer is not here yet. */
  data: T | null;
  failure: Failure | null;
  retry: () => void;
  /** Asked again after a failure: that failure stays in `failure` until the answer. */
  retrying: boolean;
}

/**
 * One list read from the server, with a way to ask again. Not here yet,
 * failed and here are three states; an empty list is the caller's fourth.
 * `what` starts the sentence shown on failure ("The jobs could not be loaded").
 *
 * A retry keeps the failure on the page until the new answer is here, so the
 * Retry button is not taken from under the person who pressed it.
 *
 * The list is of the selected project: another project is asked for anew.
 */
export function useLoad<T>(
  what: string,
  load: (signal: AbortSignal) => Promise<T>,
  key = "",
): Load<T> {
  const [data, setData] = useState<T | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [reload, setReload] = useState(0);
  /** The `key` whose failed load is being asked again; another key starts clean. */
  const [retried, setRetried] = useState<string | null>(null);
  const project = useSelectedProject();

  useEffect(() => {
    const abort = new AbortController();
    setData(null);
    if (retried !== key) setFailure(null);
    const settle = (next: T | null, failed: Failure | null) => {
      if (abort.signal.aborted) return;
      setData(next);
      setFailure(failed);
      setRetried(null);
    };
    load(abort.signal)
      .then((next) => settle(next, null))
      .catch((cause: unknown) => settle(null, describeFailure(what, cause)));
    return () => abort.abort();
  }, [reload, key, project]);

  const retry = () => {
    setRetried(key);
    setReload((count) => count + 1);
  };
  return { data, failure, retry, retrying: retried === key && failure !== null };
}
