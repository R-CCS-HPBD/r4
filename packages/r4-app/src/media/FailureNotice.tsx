import type { ReactElement } from "react";

export interface FailureState {
  /** One sentence: what failed and what to do next on this page. */
  error: string | null;
  /** The raw detail of the failure, shown apart and closed. */
  detail?: string | null;
}

/** A failure in one sentence; the raw detail is there for whoever reports
 * the problem, closed and outside the announced alert. The same form for
 * every request of the media page (UX review 2026-12-30, decision D6: the
 * tree printed `Media tree failed: … request failed: 404` while the lookups
 * beside it used this notice). */
export function FailureNotice({ state }: { state: FailureState }): ReactElement | null {
  if (!state.error) return null;
  return (
    <div className="r4-media-failure">
      <p role="alert">{state.error}</p>
      {state.detail ? (
        <details>
          <summary>Technical details</summary>
          <p><code>{state.detail}</code></p>
        </details>
      ) : null}
    </div>
  );
}
