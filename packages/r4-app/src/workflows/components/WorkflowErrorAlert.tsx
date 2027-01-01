import { useEffect, useRef } from "react";

import { WorkflowClientError, WorkflowOwnerRefusal } from "../types";
import { workflowJson } from "./workflowDisplay";
import { workflowErrorText, type WorkflowErrorContext } from "./workflowErrorText";

export interface WorkflowErrorAlertProps {
  error: unknown;
  className?: string;
  /** The element id a field points at with aria-describedby. */
  id?: string;
  /** What the user was doing, so the sentence can say what to do next. */
  context?: WorkflowErrorContext;
  /** False where the field keeps the focus (the message is announced as an alert). */
  takeFocus?: boolean;
}

const DEFAULT_CONTEXT: WorkflowErrorContext = { action: "run" };

function isError(value: unknown): value is Error {
  return value instanceof Error;
}

function errorDetail(error: unknown): string {
  if (error instanceof WorkflowOwnerRefusal) {
    if (typeof error.detail === "string") return error.detail;
    return workflowJson(error.detail === undefined ? error.body : error.detail);
  }
  if (isError(error)) return error.message;
  return typeof error === "string" ? error : workflowJson(error);
}

function errorCode(error: unknown): string | null {
  if (error instanceof WorkflowOwnerRefusal || error instanceof WorkflowClientError) return error.code;
  return null;
}

function GrantRecommitGuidance(): React.JSX.Element {
  return (
    <p className="r4-workflow-error-guidance">
      Open the run that already exists, or prepare a new run. This page never starts the same run twice: nothing was
      sent a second time and the plan is unchanged.
    </p>
  );
}

/** The service's own words: complete, never shortened, but second to the plain sentence. */
export function WorkflowErrorDetails({ error, open }: { error: unknown; open: boolean }): React.JSX.Element {
  const code = errorCode(error);
  const action = error instanceof WorkflowClientError ? error.action : null;
  return (
    <details className="r4-workflow-error-details" open={open}>
      <summary>Technical details</summary>
      {error instanceof WorkflowOwnerRefusal ? <p className="r4-workflow-error-code">HTTP {error.status}</p> : null}
      {code ? <p className="r4-workflow-error-code">Code: {code}</p> : null}
      <pre className="r4-workflow-error-detail">{errorDetail(error)}</pre>
      {action ? <p className="r4-workflow-error-action">Action: {action}</p> : null}
    </details>
  );
}

/** One plain sentence, one next step, and the complete detail on request. */
export function WorkflowErrorAlert({
  error,
  className = "",
  id,
  context = DEFAULT_CONTEXT,
  takeFocus = true,
}: WorkflowErrorAlertProps): React.JSX.Element | null {
  const alertRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (takeFocus && error !== null && error !== undefined) alertRef.current?.focus();
  }, [error, takeFocus]);
  if (error === null || error === undefined) return null;

  const text = workflowErrorText(error, context);
  const classes = `r4-workflow-error ${className}`.trim();
  return (
    <section ref={alertRef} id={id} className={classes} role="alert" aria-label="Workflow error" tabIndex={-1}>
      <p className="r4-workflow-error-sentence"><strong>{text.sentence}</strong></p>
      {text.next ? <p className="r4-workflow-error-next">{text.next}</p> : null}
      {errorCode(error) === "grant_recommit_unsupported" ? <GrantRecommitGuidance /> : null}
      <WorkflowErrorDetails error={error} open={!text.recognised} />
    </section>
  );
}
