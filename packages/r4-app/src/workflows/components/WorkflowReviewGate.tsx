import { useState, type FormEvent } from "react";

import type { ReviewGateProjection } from "../projection";

export interface WorkflowReviewGateProps {
  gate: ReviewGateProjection;
  deciding: boolean;
  onDecision(step: string, approved: boolean, comment: string): void;
}

export function WorkflowReviewGate({ gate, deciding, onDecision }: WorkflowReviewGateProps): React.JSX.Element | null {
  const [comment, setComment] = useState("");
  if (gate.state === "approved" || gate.state === "rejected") {
    return (
      <section className="r4-workflow-review-gate" data-gate-state={gate.state}>
        <h3>Review gate {gate.step}: {gate.state}</h3>
        <p>Approver: {gate.approver ?? "not returned"}</p>
        <p>Comment: {gate.comment ?? "none returned"}</p>
      </section>
    );
  }
  if (gate.state !== "waiting") return null;
  function approve(event: FormEvent): void {
    event.preventDefault();
    onDecision(gate.step, true, comment);
  }
  return (
    <section className="r4-workflow-review-gate" data-gate-state="waiting">
      <h3>Human review gate {gate.step}: waiting_approval</h3>
      <p>Only the owner-supported approve decision is sent. No browser execution or retry decision is inferred.</p>
      <form aria-label={`Review gate ${gate.step}`} onSubmit={approve}>
        <label htmlFor="r4-workflow-gate-comment">Decision comment (optional)</label>
        <textarea id="r4-workflow-gate-comment" value={comment} disabled={deciding} onChange={(event) => setComment(event.target.value)} />
        <div className="r4-workflow-gate-actions">
          <button className="r4-workflow-approve" type="submit" disabled={deciding}>Approve</button>
          <button className="r4-workflow-reject" type="button" disabled={deciding} onClick={() => onDecision(gate.step, false, comment)}>
            Reject
          </button>
        </div>
      </form>
    </section>
  );
}
