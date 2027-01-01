/** The Compute page's rows (task ux-s6a-04, src/shell2/pages/compute.ts). */

import { describe, expect, it } from "bun:test";
import {
  PROBLEMS_GROUP,
  computeItems,
  computeSummary,
  durableJobActions,
  durableJobItems,
  durableJobOf,
  endpointItems,
  jobItems,
  mergedModelItems,
  modelItems,
  modelOf,
  modelPageItems,
  modelsEmptyReason,
  problemItems,
  problemOf,
  resourceItems,
  statusState,
} from "../../src/shell2/pages/compute";
import { START_ENDPOINT_ID } from "../../src/shell2/pages/endpoint";
import { mergeModels } from "../../src/lib/models-merge";


describe("statusState", () => {
  it("maps status words, case-insensitive", () => {
    expect(statusState("Ready")).toBe("done");
    expect(statusState("completed")).toBe("done");
    expect(statusState("RUNNING")).toBe("running");
    expect(statusState("provisioning")).toBe("running");
    expect(statusState("error")).toBe("failed");
    expect(statusState("cancelled")).toBe("stopped");
    // 2026-12-25: the word beside the mark is the same one.
    expect(durableJobItems({ jobs: [{ job_id: "j", status: "cancelled" }] })[0]?.right).toBe("stopped");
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
    // 2026-12-24 (IC-05): every model offers "set as default" on `.`.
    expect(modelItems(reply)).toEqual([
      { id: "models:glm-5.3", group: "models", title: "glm-5.3", state: "done", detail: "GLM 5.3 · gateway", right: "default · ready", actions: ["default"] },
      { id: "models:kimi-k3", group: "models", title: "kimi-k3", state: "done", detail: "gateway", right: "current · provisioning", actions: ["default"] },
      { id: "models:old", group: "models", title: "old", state: "failed", detail: "local", right: "error", actions: ["default"] },
    ]);
  });

  it("wrong shapes", () => {
    for (const bad of [undefined, null, [], { models: "x" }, { models: [1, "a", null] }]) expect(modelItems(bad)).toEqual([]);
  });
});

describe("endpointItems (IC-01, 2026-12-24: the rows were the companion's label, not enterable)", () => {
  it("the model as title, the id and the address as detail, the status on the right; Enter opens the row", () => {
    const reply = {
      endpoints: [
        { id: "ep-1", label: "ep-1  running  model=glm-5.3 backend=vllm fx-node:8000", status: "running" },
        { id: "ep-2", label: "", status: "stopped" },
        { id: "", label: "no id" },
      ],
    };
    expect(endpointItems(reply)).toEqual([
      { id: "endpoints:ep-1", group: "endpoints", title: "glm-5.3", state: "done", detail: "ep-1 · fx-node:8000 (vllm)", right: "running", actions: ["stop"] },
      { id: "endpoints:ep-2", group: "endpoints", title: "ep-2", state: "stopped", detail: "", right: "stopped", actions: ["stop"] },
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
      // 2026-12-30 (persona-12): a session job opens and has its action.
      { id: "bg:j1", group: "bg", title: "fit the data", state: "done", detail: "j1", right: "completed", actions: ["open", "log"] },
      { id: "bg:j2", group: "bg", title: "j2", state: "running", detail: "", right: "running", actions: ["open", "log", "stop"] },
    ]);
  });
});

describe("resourceItems (IC-06, 2026-12-24: percentages, units, temperature, states)", () => {
  it("cpu, memory, each gpu, each scheduler job, in that order", () => {
    const reply = {
      resources: {
        gpu: [{ index: 0, utilization: 87, memory_used: 1024, memory_total: 81920, temperature: 61 }, { index: 1 }, { utilization: 3 }],
        cpu: { percent: 12.5, count: 64 },
        memory: { total: 503.2, used: 41.7, percent: 96.3 },
        slurm_jobs: [{ job_id: "468124", status: "R", name: "fit_array", time: "1:02:03", partition: "gpu", nodes: "2" }, { job_id: "7", status: "PD", name: "" }, { job_id: "" }],
        hostname: "fx-front",
      },
    };
    expect(resourceItems(reply)).toEqual([
      { id: "resources:cpu", group: "resources", title: "CPU", detail: "13% · 64 cores", right: "", state: "waiting", enterable: false },
      { id: "resources:memory", group: "resources", title: "Memory", detail: "96% · 41.7GB / 503.2GB", right: "critical", state: "failed", enterable: false },
      { id: "resources:gpu0", group: "resources", title: "GPU 0", detail: "87% · mem 1GB / 80GB · 61C", right: "high", state: "blocked", enterable: false },
      { id: "resources:gpu1", group: "resources", title: "GPU 1", detail: "", right: "", state: "waiting", enterable: false },
      { id: "resources:slurm:468124", group: "resources", title: "fit_array", detail: "job 468124 · 1:02:03 · gpu · 2 nodes", right: "R", state: "running", enterable: false },
      { id: "resources:slurm:7", group: "resources", title: "7", detail: "job 7", right: "PD", state: "waiting", enterable: false },
    ]);
  });

  it("missing or wrong parts give no row", () => {
    expect(resourceItems({ resources: { gpu: [], cpu: null, memory: null, slurm_jobs: [], hostname: "h" } })).toEqual([]);
    expect(resourceItems({ resources: { cpu: { percent: "12" }, memory: { used: 1 } } })).toEqual([]);
    expect(resourceItems({ resources: { cpu: { percent: 5 } } })).toEqual([{ id: "resources:cpu", group: "resources", title: "CPU", detail: "5%", right: "", state: "waiting", enterable: false }]);
    expect(resourceItems(undefined)).toEqual([]);
    expect(resourceItems({ resources: [] })).toEqual([]);
  });
});

describe("computeItems", () => {
  it("models, endpoints, jobs, resources; undefined replies give nothing but the row that starts an endpoint", () => {
    const items = computeItems({
      models: { models: [{ name: "m" }], current: "" },
      endpoints: undefined,
      jobs: { jobs: [{ id: "j" }] },
      resources: { resources: { cpu: { percent: 1 } } },
    });
    expect(items.map((one) => one.id)).toEqual(["models:m", START_ENDPOINT_ID, "bg:j", "resources:cpu"]);
    expect(computeItems({}).map((one) => one.id)).toEqual([START_ENDPOINT_ID]);
  });

  it("the sources whose probe failed come first (IC-04): the page said nothing of them", () => {
    const models = { models: [{ name: "m" }], current: "", problems: [{ source: "fx-lab", error: "401 unauthorized" }] };
    const items = computeItems({ models });
    expect(items[0]).toEqual({ id: "problems:0:fx-lab", group: PROBLEMS_GROUP.key, title: "fx-lab", state: "failed", detail: "401 unauthorized", right: "" });
    expect(problemOf("problems:0:fx-lab", items)).toEqual({ source: "fx-lab", error: "401 unauthorized" });
    expect(problemOf("models:m", items)).toBeNull();
    expect(problemItems([])).toEqual([]);
  });

  it("an endpoint row is filled in from the snapshot's active endpoints: tier and what is left (IC-01)", () => {
    const now = Date.UTC(2026, 11, 24, 12, 0, 0);
    const endpoints = { endpoints: [{ id: "ep-1", label: "ep-1  ready  model=fx-m backend=vllm fx-node:8000", status: "ready" }] };
    const state = { active_endpoints: [{ instance_id: "ep-1", tier: "shared", expires_at: new Date(now + 47 * 60_000).toISOString() }] };
    const row = computeItems({ endpoints, state }, now).find((one) => one.id === "endpoints:ep-1");
    expect(row).toEqual({ id: "endpoints:ep-1", group: "endpoints", title: "fx-m", state: "done", detail: "shared · ep-1 · fx-node:8000 (vllm)", right: "ready · 47 m left", actions: ["stop"] });
  });

  it("the counts of the page for its prompt row (IC-07): the start row is not an endpoint, a count of 0 is left out", () => {
    const items = computeItems({
      models: { models: [{ name: "a" }, { name: "b" }], current: "" },
      endpoints: { endpoints: [{ id: "ep-1", status: "ready" }] },
      durable: { jobs: [{ job_id: "d1", status: "running" }] },
      jobs: { jobs: [{ id: "j" }] },
    });
    expect(computeSummary(items)).toEqual(["1 endpoint", "2 jobs", "2 models"]);
    expect(computeSummary(computeItems({}))).toEqual([]);
  });
});

describe("the model list (IC-04, IC-05, C-3; 2026-12-24)", () => {
  const models = {
    models: [
      { name: "glm-5.3", source: "fx-gateway", status: "ready", label: "GLM 5.3", is_profile_default: true },
      { name: "kimi-k3", source: "fx-lab", status: "ready" },
    ],
    current: "kimi-k3",
    problems: [{ source: "fx-campus", error: "401" }],
  };
  const up = { models: [{ name: "fx-embed", source: "registry", label: "fx", running: false }, { name: "kimi-k3", running: true }], session_model: "" };

  it("one group per source, the problems first; the profile default is marked and every model offers it", () => {
    const items = modelPageItems(models, up);
    expect(items.map((one) => `${one.group}/${one.id}`)).toEqual(["problems/problems:0:fx-campus", "fx-lab/models:kimi-k3", "fx-gateway/models:glm-5.3", "registry/models:fx-embed"]);
    expect(items[2]).toEqual({ id: "models:glm-5.3", group: "fx-gateway", title: "glm-5.3", state: "done", detail: "GLM 5.3", right: "default · ready", actions: ["default"] });
  });

  it("a registry model nobody serves is not offered as if it ran: stopped, no Enter, `.` starts an endpoint", () => {
    const stopped = modelPageItems(models, up).find((one) => one.id === "models:fx-embed");
    expect(stopped).toEqual({ id: "models:fx-embed", group: "registry", title: "fx-embed", state: "stopped", detail: "fx", right: "stopped", actions: ["start"], enterable: false });
  });

  it("an empty list says why: the first probe problem", () => {
    expect(modelsEmptyReason({ models: [], problems: [{ source: "fx-lab", error: "401" }] }, undefined)).toBe("fx-lab: 401");
    expect(modelsEmptyReason(models, up)).toBe("");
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

describe("the UMRS jobs, the merged models (shell2 parity O1, O4; 2026-12-04)", () => {
  it("a durable job row is enterable and offers stop while it runs, retry once it failed, logs always", () => {
    const reply = { jobs: [{ job_id: "fx-job-1", job_type: "step", venue: "rccs", status: "running" }, { job_id: "j2", status: "failed" }, { job_id: "" }] };
    expect(durableJobItems(reply)).toEqual([
      { id: "jobs:fx-job-1", group: "jobs", title: "fx-job-1", state: "running", detail: "step · rccs", right: "running", actions: ["stop", "logs"] },
      { id: "jobs:j2", group: "jobs", title: "j2", state: "failed", detail: "", right: "failed", actions: ["retry", "logs"] },
    ]);
    expect(durableJobActions("succeeded")).toEqual(["logs"]);
    expect(durableJobOf("jobs:fx-job-1")).toBe("fx-job-1");
    expect(durableJobOf("bg:j")).toBeNull();
  });

  it("a model served right now (list_up_models) is offered beside list_models; the current one first", () => {
    const models = { models: [{ name: "glm-5.3", source: "gateway", status: "ready" }, { name: "openai/kimi", source: "gateway" }], current: "" };
    const up = { models: [{ name: "fixture-model", label: "fx", running: true }, { name: "kimi", running: true }], session_model: "fixture-model" };
    expect(mergedModelItems(models, up).map((one) => one.id)).toEqual(["models:fixture-model", "models:glm-5.3", "models:openai/kimi"]);
    // 2026-12-24: the problems are kept (a bare string is a problem with no source).
    expect(mergeModels({ models: { models: [], problems: ["gateway down"] } })).toEqual({ models: [], current: "", empty: "gateway down", problems: [{ source: "", error: "gateway down" }] });
  });
});
