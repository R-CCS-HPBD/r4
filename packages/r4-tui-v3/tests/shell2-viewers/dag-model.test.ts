/** Lane UX-S6b, task ux-s6b-03: a run's step graph from the bridge's replies. */

import { describe, expect, test } from "bun:test";
import { dagModel, stepState } from "../../src/shell2/viewers/dag-model";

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
        { name: "fetch", dependsOn: [], state: "done" },
        { name: "prep", dependsOn: ["fetch"], state: "done" },
        { name: "train", dependsOn: ["prep"], state: "running" },
        { name: "report", dependsOn: ["prep"], state: "waiting" },
        { name: "eval", dependsOn: ["train"], state: "waiting" },
      ],
      linear: false,
      topology: "definition",
      cost: "cost: 2 completed step(s) unmeasured (sacct stamp absent — never approximated)",
    });
  });

  test("without a definition: the record's rows chained in order", () => {
    const model = dagModel(DETAIL);
    expect(model).toMatchObject({ topology: "record", linear: true, workflow: "fx-pipeline" });
    expect("steps" in model ? model.steps : []).toEqual([
      { name: "fetch", dependsOn: [], state: "done" },
      { name: "prep", dependsOn: ["fetch"], state: "done" },
      { name: "train", dependsOn: ["prep"], state: "running" },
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
      { name: "a", dependsOn: [], state: "done" },
      { name: "b", dependsOn: ["a"], state: "waiting" },
      { name: "extra", dependsOn: [], state: "failed" },
    ]);
  });

  test("results.steps as an array or a map; the later row of a name wins", () => {
    const asArray = { execution: { execution_id: "r", results: { steps: [{ name: "a", status: "running" }, { name: "a", status: "succeeded" }, { status: "x" }] } } };
    const fromArray = dagModel(asArray);
    expect("steps" in fromArray ? fromArray.steps : []).toEqual([{ name: "a", dependsOn: [], state: "done" }]);
    const asMap = { execution: { execution_id: "r", results: { steps: { fetch: { status: "succeeded" }, bad: 3, train: { status: "failed" } } } } };
    const fromMap = dagModel(asMap);
    expect("steps" in fromMap ? fromMap.steps : []).toEqual([
      { name: "fetch", dependsOn: [], state: "done" },
      { name: "train", dependsOn: ["fetch"], state: "failed" },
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
      ["fit", "job 4712 · OOM killed"],
    ]);
    expect(model.label).toBe("fit@1.2.0 · 3f2a9c1d0b7e");
    expect(model.cost).toBe("cost (sacct-measured): gpu 3.0s");
  });

  test("a record with no detail adds no key", () => {
    const model = dagModel({ execution: { execution_id: "e", status: "running", steps: [{ name: "a", status: "running" }] } });
    expect(model).toEqual({ runId: "e", workflow: "", status: "running", steps: [{ name: "a", dependsOn: [], state: "running" }], linear: true, topology: "record" });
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
