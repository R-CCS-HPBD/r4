/**
 * The serving block of the canned runs (ADR-123 slice 5d/5e, 2026-12-05).
 *
 * Opt-in with `R4_PTY_FIXTURE_SERVING=1`, so every golden and journey
 * written before it stays byte-identical: without it `workflow.detail`
 * carries no `serving` key, as an older UMRS answers. The shape is UMRS's
 * `execution.serving` v1 (`umrs/src/umrs/server/workflow_serving_view.py`);
 * the remaining times are fixed numbers, as the server computes them.
 */

import type { WorkflowServing } from "../../../src/bridge/rpc-types.gen";

export const SERVING = process.env.R4_PTY_FIXTURE_SERVING === "1";

/** One ready hard-deadline endpoint for `train`, one still provisioning for
 * `eval`, and `report` waiting for any llm model. */
export function fixtureServing(): WorkflowServing {
  return {
    v: 1,
    run_terminal: false,
    endpoints: [
      {
        key: "e1",
        model: "fx-vision",
        variant: "fp16",
        origin: "started",
        visibility: "full",
        status: "ready",
        job_id: "ep-fx-0001",
        hard_deadline: true,
        serve_remaining_sec: 4320,
        keep: "run",
        keep_source: "policy",
        steps: ["train"],
      },
      {
        key: "e2",
        model: "fx-llm",
        origin: "started",
        visibility: "full",
        status: "provisioning",
        job_id: "ep-fx-0002",
        hard_deadline: true,
        serve_remaining_sec: null,
        keep: "run",
        keep_source: "default",
        steps: ["eval"],
      },
    ],
    steps: {
      train: { endpoint: "e1", phase: "routed" },
      eval: { endpoint: "e2", phase: "waiting", wait: { status: "provisioning", gives_up_in_sec: 2400 } },
      report: { endpoint: null, phase: "planned", model: null, requires: ["llm"] },
    },
  };
}

/** `{ serving }` to spread into a canned execution record, or `{}`. */
export function servingExtra(): { serving?: WorkflowServing } {
  return SERVING ? { serving: fixtureServing() } : {};
}
