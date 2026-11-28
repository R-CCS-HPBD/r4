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
