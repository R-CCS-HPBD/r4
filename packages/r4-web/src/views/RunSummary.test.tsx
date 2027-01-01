// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { describe, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { formatTime } from "../companion/format";
import {
  CommitSummary,
  formatDuration,
  planLimits,
  PlanSummary,
  planSteps,
  planTitle,
} from "./RunSummary";

function render(children: ReactNode): string {
  return renderToStaticMarkup(
    <MemoryRouter basename="/app" initialEntries={["/app/media"]}>{children}</MemoryRouter>,
  );
}

/** The plan the gateway answers for the two-step fixture workflow. */
const plan = {
  status: "ok",
  plan_id: "plan-0123",
  digest: "sha256:0123",
  expires_at: "2026-12-31T02:20:43+00:00",
  workflow_name: "steplane_two_step_fixture",
  version: "1.0.0",
  steps: [
    { name: "review", lane: "inproc", gate: true, max_wall_seconds: 0 },
    { name: "produce", lane: "podman-staged", gate: false, max_wall_seconds: 3600 },
    { name: "consume", lane: "podman-staged", gate: false, max_wall_seconds: 3600 },
  ],
  lane: "podman-staged",
  partition: null,
  max_wall_seconds: 7200,
  max_gpu_hours: 0,
};

describe("plan in words", () => {
  test("durations read as hours, minutes and seconds", () => {
    expect(formatDuration(7200)).toBe("2 h");
    expect(formatDuration(5400)).toBe("1 h 30 min");
    expect(formatDuration(45)).toBe("45 s");
    expect(formatDuration(0)).toBe("0 s");
  });

  test("reads steps, limits and the title from the plan only", () => {
    expect(planTitle(plan)).toBe("steplane_two_step_fixture 1.0.0");
    expect(planTitle({}, " typed-name ")).toBe("typed-name");
    expect(planSteps(plan).map((step) => step.name)).toEqual(["review", "produce", "consume"]);
    expect(planSteps({ steps: [{ id: "inspect" }, "junk", {}] })).toEqual([
      { name: "inspect", needsApproval: false },
    ]);
    expect(planLimits(plan)).toEqual([
      { label: "Wall time, at most", value: "2 h" },
      { label: "GPU hours, at most", value: "0" },
      { label: "Runs on", value: "podman-staged" },
    ]);
    expect(planLimits({ plan_id: "p" })).toEqual([]);
  });

  test("says what will run, its limits, the approval and the expiry before the JSON", () => {
    const markup = render(<PlanSummary plan={plan} />);

    expect(markup).toContain("Nothing has started yet.");
    expect(markup).toContain("<h4>What will run</h4>");
    expect(markup).toContain("Workflow <strong>steplane_two_step_fixture 1.0.0</strong>");
    expect(markup).toContain("3 steps, in this order:");
    expect(markup).toContain("<li>review</li><li>produce</li><li>consume</li>");
    expect(markup).toContain("<dt>Wall time, at most</dt><dd>2 h</dd>");
    expect(markup).toContain("<dt>GPU hours, at most</dt><dd>0</dd>");
    expect(markup).toContain("<strong>Needs approval:</strong>");
    expect(markup).toContain("<code>review</code>");
    // The date every page shows: the reader's zone, named; the UTC moment as tooltip.
    expect(markup).toMatch(new RegExp(
      '<strong>Plan expires:</strong> <time dateTime="2026-12-31T02:20:43\\.000Z"'
      + ' title="2026-12-31T02:20:43\\.000Z \\(UTC\\)">2026-12-3\\d \\d\\d:\\d\\d \\S+</time>\\.',
    ));
    expect(markup).toContain(`${formatTime("2026-12-31T02:20:43+00:00")}</time>`);

    const json = markup.indexOf('data-testid="workflow-plan"');
    expect(json).toBeGreaterThan(markup.indexOf("Plan expires"));
    expect(markup.slice(0, markup.indexOf("<details"))).not.toContain("max_wall_seconds");
    expect(markup).toContain("<summary>Server answer (JSON)</summary>");
    expect(markup.slice(json)).toContain("&quot;max_wall_seconds&quot;: 7200");
  });

  test("leaves out what the plan does not carry", () => {
    const markup = render(<PlanSummary plan={{ plan_id: "plan-1", steps: [{ id: "verify" }] }} typedName="seismic" />);

    expect(markup).toContain("Workflow <strong>seismic</strong>");
    expect(markup).toContain("1 step:");
    for (const absent of ["Limits", "Needs approval", "Plan expires", "Wall time", "GPU hours"]) {
      expect(markup).not.toContain(absent);
    }
  });
});

describe("start of a run in words", () => {
  const result = {
    status: "ok",
    action: "commit",
    execution_id: "wf-fixture00001",
    durable_job_id: "job-fixture0001",
    existing_run: false,
  };

  test("says the run started, with its ids, the outputs button and the way to Jobs", () => {
    const markup = render(
      <CommitSummary result={result} reviewExecutionId="wf-fixture00001" onOpenRun={() => {}} />,
    );

    expect(markup).toContain('<h3 id="workflow-run-started" role="status" tabindex="-1">Run started</h3>');
    expect(markup).toContain("<dt>Run id</dt><dd><code>wf-fixture00001</code></dd>");
    expect(markup).toContain("<dt>Job id</dt><dd><code>job-fixture0001</code></dd>");
    expect(markup).toContain(">Review outputs</button>");
    expect(markup).toMatch(/<a[^>]*href="\/app\/jobs"[^>]*>Follow it in Jobs<\/a>/);
    const json = markup.indexOf('data-testid="workflow-commit-result"');
    expect(json).toBeGreaterThan(markup.indexOf("Follow it in Jobs"));
    expect(markup.slice(0, markup.indexOf("<details"))).not.toContain("existing_run");
  });

  test("says so when the run already existed", () => {
    const markup = render(
      <CommitSummary result={{ ...result, existing_run: true }} reviewExecutionId="wf-fixture00001" />,
    );

    expect(markup).toContain(">This run already existed</h3>");
    expect(markup).toContain("no second run was created");
    expect(markup).not.toContain(">Run started<");
    expect(markup).not.toContain("Review outputs");
  });

  test("does not claim a start without a run id", () => {
    const markup = render(<CommitSummary result={{ status: "queued" }} reviewExecutionId={null} />);

    expect(markup).toContain("The server answered without a run id");
    expect(markup).not.toContain("Run started");
  });
});
