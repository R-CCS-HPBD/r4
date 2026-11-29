import { useEffect, useRef } from "react";

import { WorkflowClientError, WorkflowOwnerRefusal } from "../types";
import { workflowJson } from "./workflowDisplay";

export interface WorkflowErrorAlertProps {
  error: unknown;
  className?: string;
}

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
      Read the existing execution status or create a fresh plan. Grant-backed recommit is unsupported; no automatic
      second commit was sent and the signed plan is unchanged.
    </p>
  );
}

/** Owner detail is complete and wrapped, never shortened into a toast. */
export function WorkflowErrorAlert({ error, className = "" }: WorkflowErrorAlertProps): React.JSX.Element | null {
  const alertRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (error !== null && error !== undefined) alertRef.current?.focus();
  }, [error]);
  if (error === null || error === undefined) return null;

  const owner = error instanceof WorkflowOwnerRefusal;
  const client = error instanceof WorkflowClientError;
  const code = errorCode(error);
  const classes = `r4-workflow-error ${className}`.trim();
  return (
    <section ref={alertRef} className={classes} role="alert" aria-label="Workflow error" tabIndex={-1}>
      <strong>{owner ? `Workflow owner refusal (HTTP ${error.status})` : "Workflow operation stopped"}</strong>
      {code ? <p className="r4-workflow-error-code">x-platform-error-code: {code}</p> : null}
      <pre className="r4-workflow-error-detail">{errorDetail(error)}</pre>
      {client && error.action ? <p className="r4-workflow-error-action">Action: {error.action}</p> : null}
      {code === "grant_recommit_unsupported" ? <GrantRecommitGuidance /> : null}
    </section>
  );
}
