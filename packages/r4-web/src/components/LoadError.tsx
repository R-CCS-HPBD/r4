/**
 * A load that failed: one sentence, the next step, the raw answer folded.
 */

import type { Failure } from "../companion/format";

interface LoadErrorProps {
  failure: Failure;
  /** Asks again. Left out where the page has its own control for that. */
  onRetry?: () => void;
  retryLabel?: string;
  /**
   * The next answer is on its way. The box stays, and its button stays
   * focusable (`aria-disabled`, not `disabled`), so a person at the keyboard
   * is still on Retry when it fails again.
   */
  retrying?: boolean;
}

/** Where focus goes when the box leaves: the part of the page the answer fills. */
const AFTER_LOAD = "[data-focus-after-load], main";

/**
 * When the answer arrives the box is taken away. If focus was inside it,
 * hand it to the surrounding part of the page instead of losing it to the
 * top of the document.
 */
export function keepFocusNearby(box: HTMLElement | null): (() => void) | undefined {
  if (!box) return undefined;
  return () => {
    if (!box.contains(document.activeElement)) return;
    const target = box.closest<HTMLElement>(AFTER_LOAD);
    if (!target) return;
    if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
    target.focus();
  };
}

export function LoadError({ failure, onRetry, retryLabel = "Retry", retrying = false }: LoadErrorProps) {
  return (
    <div role="alert" className="r4-load-error" ref={keepFocusNearby}>
      <p>{failure.sentence}</p>
      {onRetry ? (
        <button
          type="button"
          className="r4-action"
          aria-disabled={retrying || undefined}
          onClick={retrying ? undefined : onRetry}
        >
          {retrying ? "Retrying…" : retryLabel}
        </button>
      ) : null}
      {failure.detail ? (
        <details className="r4-details">
          <summary>Details</summary>
          <p className="r4-load-error-detail">{failure.detail}</p>
        </details>
      ) : null}
    </div>
  );
}

/** One sentence under a page's title: what the page lists. */
export function Purpose({ children }: { children: React.ReactNode }) {
  return <p className="r4-purpose">{children}</p>;
}
