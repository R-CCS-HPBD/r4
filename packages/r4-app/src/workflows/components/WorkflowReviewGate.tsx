import { useEffect, useRef, useState, type FormEvent } from "react";

import type { ReviewGateProjection } from "../projection";

/** The decision this page sent last and the service accepted. */
export interface SentGateDecision {
  step: string;
  approved: boolean;
}

export interface WorkflowReviewGateProps {
  gate: ReviewGateProjection;
  executionId: string;
  deciding: boolean;
  sent: SentGateDecision | null;
  onDecision(step: string, approved: boolean, comment: string): void;
}

function DecidedGate({ gate }: { gate: Extract<ReviewGateProjection, { state: "approved" | "rejected" }> }): React.JSX.Element {
  return (
    <>
      <h3>Step {gate.step}: {gate.state}</h3>
      <p>{gate.state === "approved" ? "Approved" : "Rejected"} by: {gate.approver ?? "not recorded"}</p>
      <p>Comment: {gate.comment || "none"}</p>
    </>
  );
}

/** Said once the service accepted the decision: the form never just disappears. */
function SentNotice({ sent }: { sent: SentGateDecision }): React.JSX.Element {
  return (
    <p className="r4-workflow-gate-sent" role="status">
      {sent.approved
        ? `Approved step ${sent.step}. The run continues.`
        : `Rejected step ${sent.step}. The run has ended and cannot be resumed.`}
    </p>
  );
}

interface RejectConfirmProps {
  step: string;
  executionId: string;
  comment: string;
  deciding: boolean;
  onConfirm(): void;
  onKeep(): void;
}

/** Reject ends the run: it asks once, names the step and the run, and says what happens. */
function RejectConfirm({ step, executionId, comment, deciding, onConfirm, onKeep }: RejectConfirmProps): React.JSX.Element {
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => keep.current?.focus(), []);
  return (
    <div className="r4-workflow-gate-confirm" role="group" aria-labelledby="r4-workflow-gate-confirm-question">
      <p id="r4-workflow-gate-confirm-question">
        <strong>Reject step {step} of run {executionId}?</strong> The run ends and cannot be resumed.
      </p>
      <p className="r4-workflow-gate-note">
        {comment.trim() ? `Your comment is sent with this rejection: “${comment.trim()}”` : "No comment is sent with this rejection."}
      </p>
      <div className="r4-workflow-gate-actions">
        <button ref={keep} className="r4-workflow-keep-waiting" type="button" disabled={deciding} onClick={onKeep}>Keep waiting</button>
        <button className="r4-workflow-reject-confirm r4-workflow-danger" type="button" disabled={deciding} onClick={onConfirm}>
          Reject and end run
        </button>
      </div>
    </div>
  );
}

interface GateFormProps {
  step: string;
  executionId: string;
  deciding: boolean;
  onDecision(step: string, approved: boolean, comment: string): void;
}

function GateForm({ step, executionId, deciding, onDecision }: GateFormProps): React.JSX.Element {
  const [comment, setComment] = useState("");
  const [confirming, setConfirming] = useState(false);
  const reject = useRef<HTMLButtonElement>(null);
  const withComment = comment.trim() !== "";
  function approve(event: FormEvent): void {
    event.preventDefault();
    if (!confirming) onDecision(step, true, comment);
  }
  function keepWaiting(): void {
    setConfirming(false);
    queueMicrotask(() => reject.current?.focus());
  }
  return (
    <form aria-label={`Decision on step ${step}`} onSubmit={approve}>
      <label htmlFor="r4-workflow-gate-comment">Comment (optional)</label>
      <textarea
        id="r4-workflow-gate-comment"
        value={comment}
        rows={2}
        disabled={deciding || confirming}
        aria-describedby="r4-workflow-gate-comment-hint"
        onChange={(event) => setComment(event.target.value)}
      />
      <small id="r4-workflow-gate-comment-hint">The comment is sent with the button you press, and recorded with that decision.</small>
      {confirming ? (
        <RejectConfirm
          step={step}
          executionId={executionId}
          comment={comment}
          deciding={deciding}
          onConfirm={() => onDecision(step, false, comment)}
          onKeep={keepWaiting}
        />
      ) : (
        <div className="r4-workflow-gate-actions">
          <button className="r4-workflow-approve r4-workflow-primary" type="submit" disabled={deciding}>
            {withComment ? "Approve and send comment" : "Approve"}
          </button>
          <button ref={reject} className="r4-workflow-reject r4-workflow-danger" type="button" disabled={deciding} onClick={() => setConfirming(true)}>
            {withComment ? "Reject with comment…" : "Reject…"}
          </button>
        </div>
      )}
    </form>
  );
}

function gateState(gate: ReviewGateProjection, sent: SentGateDecision | null): string | null {
  if (gate.state === "waiting" || gate.state === "approved" || gate.state === "rejected") return gate.state;
  return sent ? "sent" : null;
}

function WaitingGate({ gate, executionId, deciding, onDecision }: Omit<WorkflowReviewGateProps, "sent">): React.JSX.Element {
  return (
    <>
      <h3>Step {gate.step} is waiting for your approval</h3>
      <p>Approve lets the run continue. Reject ends the run; it cannot be resumed.</p>
      <GateForm step={gate.step} executionId={executionId} deciding={deciding} onDecision={onDecision} />
    </>
  );
}

function SettledGate({ gate, sent }: Pick<WorkflowReviewGateProps, "gate" | "sent">): React.JSX.Element {
  return (
    <>
      {gate.state === "approved" || gate.state === "rejected" ? <DecidedGate gate={gate} /> : null}
      {sent ? <SentNotice sent={sent} /> : null}
    </>
  );
}

export function WorkflowReviewGate(props: WorkflowReviewGateProps): React.JSX.Element | null {
  const { gate, sent } = props;
  const section = useRef<HTMLElement>(null);
  const waiting = gate.state === "waiting";
  // The buttons that held the focus are gone once a decision is sent: keep the focus in this section.
  useEffect(() => {
    if (sent && !waiting) section.current?.focus();
  }, [sent, waiting]);
  const state = gateState(gate, sent);
  if (state === null) return null;
  return (
    <section ref={section} className="r4-workflow-review-gate" data-gate-state={state} tabIndex={-1} aria-label={`Approval of step ${gate.step}`}>
      {waiting ? <WaitingGate {...props} /> : <SettledGate gate={gate} sent={sent} />}
    </section>
  );
}
