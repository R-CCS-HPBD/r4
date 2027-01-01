/** Lane UX-S6b, task ux-s6b-03: a run's step graph from the bridge's replies. */

import { describe, expect, test } from "bun:test";
import { NO_DEFINITION, NO_WORKFLOW_NAME, costText, dagModel, stepState } from "../../src/shell2/viewers/dag-model";

/** The fixture bridge's run (tests/pty-live/fixture-bridge/server.ts). */
const DETAIL = {
  execution: {
    execution_id: "fxwf-run-0001",
    workflow_name: "fx-pipeline",
    status: "running",
    steps: [
      { name: "fetch", status: "succeeded" },
      { name: "prep", status: "succeeded" },
      { name: "train", status: "running" },
    ],
  },
};
const PACKAGE = {
  workflow_name: "fx-pipeline",
  steps: [
    { name: "fetch" },
    { name: "prep", depends_on: ["fetch"] },
    { name: "train", depends_on: ["prep"] },
    { name: "report", depends_on: ["prep"] },
    { name: "eval", depends_on: ["train"] },
  ],
};

describe("stepState", () => {
  test("the status words of the runner map to the core's state keys", () => {
    const cases: Array<[unknown, string]> = [
      ["succeeded", "done"],
      ["COMPLETED", "done"],
      ["ok", "done"],
      ["running", "running"],
      ["submitted", "running"],
      ["in_progress", "running"],
      ["failed", "failed"],
      ["error", "failed"],
      ["skipped", "blocked"],
      ["denied", "blocked"],
      ["waiting_approval", "needsYou"],
      ["cancelled", "stopped"],
      ["canceled", "stopped"],
      ["stopped", "stopped"],
      ["pending", "waiting"],
      ["paused", "waiting"],
      ["", "waiting"],
      [undefined, "waiting"],
      [42, "waiting"],
    ];
    for (const [raw, key] of cases) expect([raw, stepState(raw)]).toEqual([raw, key]);
  });
});

describe("dagModel", () => {
  test("a record that is not readable is an error", () => {
    const error = { error: "the run record is not readable" };
    expect(dagModel(null)).toEqual(error);
    expect(dagModel({})).toEqual(error);
    expect(dagModel({ execution: { execution_id: "" } })).toEqual(error);
    expect(dagModel({ execution: "x" })).toEqual(error);
  });

  test("with the definition: its order and edges, the record's states, waiting for the rest", () => {
    expect(dagModel(DETAIL, PACKAGE)).toEqual({
      runId: "fxwf-run-0001",
      workflow: "fx-pipeline",
      status: "running",
      steps: [
        // 2026-12-24: the record's status word is kept (the list says it).
        { name: "fetch", dependsOn: [], state: "done", status: "succeeded" },
        { name: "prep", dependsOn: ["fetch"], state: "done", status: "succeeded" },
        { name: "train", dependsOn: ["prep"], state: "running", status: "running" },
        { name: "report", dependsOn: ["prep"], state: "waiting" },
        { name: "eval", dependsOn: ["train"], state: "waiting" },
      ],
      linear: false,
      topology: "definition",
      cost: "cost not measured for 2 steps",
    });
  });

  test("without a definition: the record's rows chained in order", () => {
    const model = dagModel(DETAIL);
    expect(model).toMatchObject({ topology: "record", linear: true, workflow: "fx-pipeline" });
    expect("steps" in model ? model.steps : []).toEqual([
      { name: "fetch", dependsOn: [], state: "done", status: "succeeded" },
      { name: "prep", dependsOn: ["fetch"], state: "done", status: "succeeded" },
      { name: "train", dependsOn: ["prep"], state: "running", status: "running" },
    ]);
  });

  test("a definition with no depends_on at all is chained too", () => {
    const pkg = { steps: [{ name: "a" }, { name: "b", depends_on: null }, { name: "c", depends_on: [] }] };
    const model = dagModel({ execution: { execution_id: "r" } }, pkg);
    expect(model).toMatchObject({ topology: "definition", linear: true, workflow: "", status: "" });
    expect("steps" in model ? model.steps.map((s) => s.dependsOn) : []).toEqual([[], ["a"], ["b"]]);
  });

  test("edges to unknown steps, repeats and junk items are dropped", () => {
    const pkg = {
      workflow_name: "from-pkg",
      steps: [{ name: "a" }, { name: "b", depends_on: ["a", "ghost", "a", 7, "b"] }, "junk", { name: "" }, { name: "a" }],
    };
    const model = dagModel({ execution: { execution_id: "r", workflow_name: "" } }, pkg);
    expect(model).toMatchObject({ workflow: "from-pkg", linear: false });
    expect("steps" in model ? model.steps : []).toEqual([
      { name: "a", dependsOn: [], state: "waiting" },
      { name: "b", dependsOn: ["a"], state: "waiting" },
    ]);
  });

  test("record rows the definition lacks are appended with no edge", () => {
    const detail = { execution: { execution_id: "r", steps: [{ name: "extra", status: "failed" }, { name: "a", status: "ok" }] } };
    const model = dagModel(detail, { steps: [{ name: "a" }, { name: "b", depends_on: ["a"] }] });
    expect("steps" in model ? model.steps : []).toEqual([
      { name: "a", dependsOn: [], state: "done", status: "ok" },
      { name: "b", dependsOn: ["a"], state: "waiting" },
      { name: "extra", dependsOn: [], state: "failed", status: "failed" },
    ]);
  });

  test("results.steps as an array or a map; the later row of a name wins", () => {
    const asArray = { execution: { execution_id: "r", results: { steps: [{ name: "a", status: "running" }, { name: "a", status: "succeeded" }, { status: "x" }] } } };
    const fromArray = dagModel(asArray);
    expect("steps" in fromArray ? fromArray.steps : []).toEqual([{ name: "a", dependsOn: [], state: "done", status: "succeeded" }]);
    const asMap = { execution: { execution_id: "r", results: { steps: { fetch: { status: "succeeded" }, bad: 3, train: { status: "failed" } } } } };
    const fromMap = dagModel(asMap);
    expect("steps" in fromMap ? fromMap.steps : []).toEqual([
      { name: "fetch", dependsOn: [], state: "done", status: "succeeded" },
      { name: "train", dependsOn: ["fetch"], state: "failed", status: "failed" },
    ]);
  });

  test("execution.steps wins over results.steps; no step at all is an empty linear model", () => {
    const both = { execution: { execution_id: "r", steps: [{ name: "x" }], results: { steps: [{ name: "y" }] } } };
    const model = dagModel(both);
    expect("steps" in model ? model.steps.map((s) => s.name) : []).toEqual(["x"]);
    expect(dagModel({ execution: { execution_id: "r" } })).toEqual({
      runId: "r",
      workflow: "",
      status: "",
      steps: [],
      linear: true,
      topology: "record",
      note: NO_WORKFLOW_NAME,
    });
  });

  test("a dependency may name a step the definition declares later", () => {
    const pkg = { steps: [{ name: "b", depends_on: ["a"] }, { name: "a" }] };
    expect(dagModel({ execution: { execution_id: "r" } }, pkg)).toMatchObject({
      steps: [
        { name: "b", dependsOn: ["a"], state: "waiting" },
        { name: "a", dependsOn: [], state: "waiting" },
      ],
      linear: false,
      topology: "definition",
    });
  });

  test("a package that is not a definition is ignored", () => {
    for (const pkg of [undefined, null, {}, { steps: [] }, { steps: "x" }]) {
      expect(dagModel(DETAIL, pkg)).toMatchObject({ topology: "record" });
    }
  });
});

describe("costText (2026-12-25)", () => {
  test("plain words: no accounting tool, no field name", () => {
    expect(costText({ measuredGpuSeconds: 0, unmeasured: 0 })).toBe("");
    expect(costText({ measuredGpuSeconds: 0, unmeasured: 1 })).toBe("cost not measured for 1 step");
    expect(costText({ measuredGpuSeconds: 12, unmeasured: 2 })).toBe("gpu time 12.0s · not measured for 2 steps");
  });
});

describe("dagModel: run detail (shell2 parity D7, 2026-12-04)", () => {
  const RECORD = {
    execution: {
      execution_id: "ex-9",
      workflow_name: "fit",
      workflow_version: "1.2.0",
      source_sha256: "3f2a9c1d0b7e55aa",
      status: "running",
      steps: [
        { name: "pick", status: "succeeded" },
        { name: "fit", status: "failed" },
      ],
      results: {
        steps: {
          pick: { status: "succeeded", extra: { slurm: { elapsed_seconds: 12.4, gpu_seconds: 3, job_id: "4711" } } },
          fit: { status: "failed", error: "OOM\nkilled", extra: { slurm: { job_id: "4712" } } },
        },
      },
    },
  };

  test("each step carries elapsed, GPU seconds, the Slurm job and the error; the run its version, digest and cost", () => {
    const model = dagModel(RECORD);
    if ("error" in model) throw new Error(model.error);
    expect(model.steps.map((step) => [step.name, step.detail])).toEqual([
      ["pick", "12s · gpu 3.0s · job 4711"],
      ["fit", "job 4712"],
    ]);
    // 2026-12-24: the error is a field of its own (rows of its own under
    // the step), the digest a fact of the run (the label is `name@version`).
    expect(model.steps.map((step) => step.error)).toEqual([undefined, "OOM\nkilled"]);
    expect(model.label).toBe("fit@1.2.0");
    expect(model.facts?.digest).toBe("3f2a9c1d0b7e");
    // The run itself still runs: no state row yet.
    expect(model.attention).toBeUndefined();
    expect(model.cost).toBe("gpu time 3.0s");
  });

  test("a record with no detail adds no key", () => {
    const model = dagModel({ execution: { execution_id: "e", status: "running", steps: [{ name: "a", status: "running" }] } });
    expect(model).toEqual({ runId: "e", workflow: "", status: "running", steps: [{ name: "a", dependsOn: [], state: "running", status: "running" }], linear: true, topology: "record", note: NO_WORKFLOW_NAME });
  });
});

describe("dagModel: serving (ADR-123 slice 5e, 2026-12-05)", () => {
  const SERVING = {
    v: 1,
    run_terminal: false,
    endpoints: [
      { key: "e1", model: "sam3.1", variant: "fp16", origin: "started", visibility: "full", status: "ready", hard_deadline: true, serve_remaining_sec: 4320, keep: "run", keep_source: "policy", steps: ["train"] },
      { key: "e2", model: "qwen3-32b", origin: "started", visibility: "full", status: "provisioning", hard_deadline: true, serve_remaining_sec: null, keep: "run", keep_source: "default", steps: ["eval"] },
    ],
    steps: {
      train: { endpoint: "e1", phase: "routed" },
      report: { endpoint: null, phase: "planned", model: null, requires: ["llm"] },
    },
  };
  const withServing = (serving: unknown) => ({ execution: { ...DETAIL.execution, serving } });

  test("serving record yields model.serving and tags steps", () => {
    const model = dagModel(withServing(SERVING), PACKAGE);
    if ("error" in model) throw new Error(model.error);
    expect(model.serving).toEqual({
      summary: "serving 1/2 ready",
      rows: [
        { state: "runningStatic", text: "READY sam3.1/fp16 1h12m left · keep:run" },
        { state: "waiting", text: "PROVISIONING qwen3-32b window@ready · keep:run (default)" },
      ],
      note: "",
      asOfRunEnd: false,
      live: false,
    });
    const serve = Object.fromEntries(model.steps.map((step) => [step.name, step.serve]));
    expect(serve).toEqual({
      fetch: undefined,
      prep: undefined,
      train: { state: "runningStatic", text: "READY sam3.1/fp16 1h12m left" },
      report: { state: "waiting", text: "PLANNED any llm model" },
      eval: undefined,
    });
    expect(model.steps.find((step) => step.name === "fetch")).not.toHaveProperty("serve");
  });

  test("record without serving adds no key", () => {
    for (const detail of [DETAIL, withServing({ v: 1, endpoints: [], steps: {} })]) {
      const model = dagModel(detail, PACKAGE);
      if ("error" in model) throw new Error(model.error);
      expect(model).not.toHaveProperty("serving");
      expect(model.steps.some((step) => "serve" in step)).toBe(false);
    }
  });

  test("an unavailable block is one note; an ended run with a kept window stays live", () => {
    const gone = dagModel(withServing({ v: 1, unavailable: "record_not_in_memory" }));
    if ("error" in gone) throw new Error(gone.error);
    expect(gone.serving).toMatchObject({ rows: [], note: "serving: detail unavailable (run record not in memory)", live: false });
    const kept = { ...SERVING, run_terminal: true, endpoints: [{ ...SERVING.endpoints[0], keep: "window" }] };
    const ended = dagModel(withServing(kept));
    if ("error" in ended) throw new Error(ended.error);
    // Read again while live, so the section is current: no `(as of run end)`.
    expect(ended.serving).toMatchObject({ asOfRunEnd: false, live: true });
  });

  test("as of run end only once the reads stop (review 2026-12-05)", () => {
    const stopped = { ...SERVING, run_terminal: true, endpoints: [{ ...SERVING.endpoints[0], keep: "window", status: "expired" }] };
    const ended = dagModel(withServing(stopped));
    if ("error" in ended) throw new Error(ended.error);
    expect(ended.serving).toMatchObject({ asOfRunEnd: true, live: false });
  });
});

describe("dagModel: the run's identity, state and clock (lane runs, 2026-12-24)", () => {
  const RECORD = {
    execution_id: "ex-1",
    workflow_name: "fit",
    workflow_version: "2.0.0",
    source_sha256: "ab".repeat(32),
    status: "running",
    user_id: "fx-user",
    submitted_at: 90,
    started_at: 100,
    progress: 0.2,
    steps_total: 5,
    steps_done: 1,
    durable_job_id: "fx-job-1",
    params: { project_id: "fx" },
    artifacts: ["a", "b"],
    steps: [
      { name: "a", status: "succeeded", started_at: 100, finished_at: 130.4 },
      { name: "b", status: "running", started_at: 130 },
    ],
  };
  const model = (execution: object, pkg?: unknown, pkgError = "") => {
    const built = dagModel({ execution }, pkg, pkgError);
    if ("error" in built) throw new Error(built.error);
    return built;
  };

  test("WJ-09: who, when, where, what code, the record's own totals, its job and its artifacts", () => {
    const built = model(RECORD);
    expect(built.label).toBe("fit@2.0.0");
    expect(built.facts).toEqual({ startedAt: 100_000, user: "fx-user", project: "fx", percent: 20, done: 1, total: 5, digest: "abababababab", jobId: "fx-job-1" });
    expect(built.outputs).toBe(2);
    // The durable job's project wins over the parameter; a finished run has its end.
    const ended = model({ ...RECORD, status: "succeeded", finished_at: 400, durable_job: { project_id: "fx-other" } });
    expect(ended.facts).toMatchObject({ finishedAt: 400_000, project: "fx-other" });
    // A record that has not started yet counts from when it was submitted.
    expect(model({ ...RECORD, started_at: null }).facts?.startedAt).toBe(90_000);
  });

  test("a step's time is the record's own clock: seconds once it ended, its start while it runs", () => {
    const [a, b] = model(RECORD).steps;
    expect(a).toEqual({ name: "a", dependsOn: [], state: "done", status: "succeeded", seconds: 30 });
    expect(b).toEqual({ name: "b", dependsOn: ["a"], state: "running", status: "running", startedAt: 130_000 });
    // The scheduler's measured time, when the record has it, is in `detail` and wins.
    const measured = model({ ...RECORD, results: { steps: { a: { status: "succeeded", extra: { slurm: { elapsed_seconds: 28 } } } } } });
    expect(measured.steps[0]).toEqual({ name: "a", dependsOn: [], state: "done", status: "succeeded", detail: "28s" });
  });

  test("WJ-04: a step at a manual gate is what the run needs; a failure names its step and its error's first line", () => {
    const gate = model({ ...RECORD, status: "waiting_approval", steps: [RECORD.steps[0], { name: "b", status: "waiting_approval" }] });
    expect(gate.attention).toEqual({ kind: "gate", step: "b" });
    expect(gate.steps[1]).toMatchObject({ state: "needsYou", status: "waiting_approval" });
    const failed = model({ ...RECORD, status: "failed", error: "\nstep b failed: OOM\ntraceback", steps: [RECORD.steps[0], { name: "b", status: "failed", error: "OOM killed" }] });
    expect(failed.attention).toEqual({ kind: "failed", step: "b", error: "step b failed: OOM" });
    // Without a run error the step's own is used.
    const bare = model({ ...RECORD, status: "failed", steps: [{ name: "b", status: "failed", error: "OOM killed\nmore" }] });
    expect(bare.attention).toEqual({ kind: "failed", step: "b", error: "OOM killed" });
    // A stop that was asked for, while the run still lives; not once it ended.
    expect(model({ ...RECORD, cancel_requested: true }).attention).toEqual({ kind: "stopping" });
    expect(model({ ...RECORD, status: "cancelled", cancel_requested: true }).attention).toBeUndefined();
    expect(model(RECORD).attention).toBeUndefined();
  });

  test("WJ-21: a graph drawn without a definition says so, and why", () => {
    expect(model(RECORD).note).toBe(NO_DEFINITION);
    expect(model(RECORD, undefined, "workflow.not_found").note).toBe(`${NO_DEFINITION} (workflow.not_found)`);
    expect(model({ ...RECORD, workflow_name: "" }).note).toBe(NO_WORKFLOW_NAME);
    expect(model(RECORD, { steps: [{ name: "a" }, { name: "b", depends_on: ["a"] }] }).note).toBeUndefined();
  });
});
