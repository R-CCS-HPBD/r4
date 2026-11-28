/** The Compute page's rows (task ux-s6a-04, src/shell2/pages/compute.ts). */

import { describe, expect, it } from "bun:test";
import { computeItems, endpointItems, jobItems, modelItems, modelOf, resourceItems, statusState } from "../../src/shell2/pages/compute";


describe("statusState", () => {
  it("maps status words, case-insensitive", () => {
    expect(statusState("Ready")).toBe("done");
    expect(statusState("completed")).toBe("done");
    expect(statusState("RUNNING")).toBe("running");
    expect(statusState("provisioning")).toBe("running");
    expect(statusState("error")).toBe("failed");
    expect(statusState("cancelled")).toBe("stopped");
    expect(statusState("pending")).toBe("waiting");
    expect(statusState("")).toBe("waiting");
  });
});

describe("modelItems", () => {
  const reply = {
    models: [
      { name: "glm-5.3", source: "gateway", status: "ready", label: "GLM 5.3", is_profile_default: true },
      { name: "kimi-k3", source: "gateway", status: "provisioning", label: "kimi-k3", is_profile_default: false },
      { name: "", source: "x" },
      { name: "old", source: "local", status: "error" },
      { name: "glm-5.3", source: "dup" },
    ],
    current: "kimi-k3",
    problems: [],
  };

  it("one row per model, in the server's order; the current one is done", () => {
    expect(modelItems(reply)).toEqual([
      { id: "models:glm-5.3", group: "models", title: "glm-5.3", state: "done", detail: "GLM 5.3 · gateway", right: "default · ready" },
      { id: "models:kimi-k3", group: "models", title: "kimi-k3", state: "done", detail: "gateway", right: "current · provisioning" },
      { id: "models:old", group: "models", title: "old", state: "failed", detail: "local", right: "error" },
    ]);
  });

  it("wrong shapes", () => {
    for (const bad of [undefined, null, [], { models: "x" }, { models: [1, "a", null] }]) expect(modelItems(bad)).toEqual([]);
  });
});

describe("endpointItems", () => {
  it("label as title with the id as detail; the id alone when there is no label", () => {
    const reply = {
      endpoints: [
        { id: "ep-1", label: "glm on gpu", status: "running" },
        { id: "ep-2", label: "", status: "stopped" },
        { id: "", label: "no id" },
      ],
    };
    expect(endpointItems(reply)).toEqual([
      { id: "endpoints:ep-1", group: "endpoints", title: "glm on gpu", state: "running", detail: "ep-1", right: "running" },
      { id: "endpoints:ep-2", group: "endpoints", title: "ep-2", state: "stopped", detail: "", right: "stopped" },
    ]);
  });
});

describe("jobItems", () => {
  it("the task description as title, the id as detail", () => {
    const reply = {
      jobs: [
        { id: "j1", session_id: "s", status: "completed", started_at: "2026-11-27T10:00:00Z", task_description: "fit the data" },
        { id: "j2", session_id: "s", status: "running", started_at: "2026-11-27T10:00:00Z", task_description: null },
      ],
    };
    expect(jobItems(reply)).toEqual([
      { id: "jobs:j1", group: "jobs", title: "fit the data", state: "done", detail: "j1", right: "completed" },
      { id: "jobs:j2", group: "jobs", title: "j2", state: "running", detail: "", right: "running" },
    ]);
  });
});

describe("resourceItems", () => {
  it("cpu, memory, each gpu, each scheduler job, in that order", () => {
    const reply = {
      resources: {
        gpu: [{ index: 0, utilization: 87, memory_used: 1024, memory_total: 81920 }, { index: 1 }, { utilization: 3 }],
        cpu: { percent: 12.5, count: 64 },
        memory: { total: 503.2, used: 41.7, percent: 8.3 },
        slurm_jobs: [{ job_id: "468124", status: "R", name: "fit_array" }, { job_id: "7", status: "PD", name: "" }, { job_id: "" }],
        hostname: "front-1",
      },
    };
    expect(resourceItems(reply)).toEqual([
      { id: "resources:cpu", group: "resources", title: "CPU", detail: "12.5% · 64 cores", right: "" },
      { id: "resources:memory", group: "resources", title: "Memory", detail: "41.7 / 503.2 GB", right: "" },
      { id: "resources:gpu0", group: "resources", title: "GPU 0", detail: "87% · 1024 / 81920 MiB", right: "" },
      { id: "resources:gpu1", group: "resources", title: "GPU 1", detail: "", right: "" },
      { id: "resources:slurm:468124", group: "resources", title: "fit_array", detail: "job 468124", right: "R" },
      { id: "resources:slurm:7", group: "resources", title: "7", detail: "job 7", right: "PD" },
    ]);
  });

  it("missing or wrong parts give no row", () => {
    expect(resourceItems({ resources: { gpu: [], cpu: null, memory: null, slurm_jobs: [], hostname: "h" } })).toEqual([]);
    expect(resourceItems({ resources: { cpu: { percent: "12" }, memory: { used: 1 } } })).toEqual([]);
    expect(resourceItems({ resources: { cpu: { percent: 5 } } })).toEqual([{ id: "resources:cpu", group: "resources", title: "CPU", detail: "5%", right: "" }]);
    expect(resourceItems(undefined)).toEqual([]);
    expect(resourceItems({ resources: [] })).toEqual([]);
  });
});

describe("computeItems", () => {
  it("models, endpoints, jobs, resources; undefined replies give nothing", () => {
    const items = computeItems({
      models: { models: [{ name: "m" }], current: "" },
      endpoints: undefined,
      jobs: { jobs: [{ id: "j" }] },
      resources: { resources: { cpu: { percent: 1 } } },
    });
    expect(items.map((one) => one.id)).toEqual(["models:m", "jobs:j", "resources:cpu"]);
    expect(computeItems({})).toEqual([]);
  });
});

describe("modelOf", () => {
  it("the name of a models: id", () => {
    expect(modelOf("models:glm-5.3")).toBe("glm-5.3");
    expect(modelOf("models:a:b")).toBe("a:b");
    expect(modelOf("models:")).toBeNull();
    expect(modelOf("jobs:j1")).toBeNull();
  });
});
